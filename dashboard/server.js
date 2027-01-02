import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import * as db from './lib/db.js';
import * as r2 from './lib/r2.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = process.env.FIREBASE_APPLET_CONFIG_JSON
  ? JSON.parse(process.env.FIREBASE_APPLET_CONFIG_JSON)
  : fs.existsSync(firebaseConfigPath)
    ? JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'))
    : (() => {
        throw new Error(
          'Missing dashboard/firebase-applet-config.json (copy firebase-applet-config.example.json or set FIREBASE_APPLET_CONFIG_JSON).'
        );
      })();
const initialCatalog = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'data', 'initial-catalog.json'), 'utf8')
);
const editorPlansPath = path.join(__dirname, 'data', 'editor-plans.json');
const editorPlans = fs.existsSync(editorPlansPath)
  ? JSON.parse(fs.readFileSync(editorPlansPath, 'utf8'))
  : {};

const allowedDriveVideoIds = new Set();
for (const prod of initialCatalog) {
  for (const post of prod.posts || []) {
    if (post.driveFileId) allowedDriveVideoIds.add(post.driveFileId);
    if (post.shortDriveFileId) allowedDriveVideoIds.add(post.shortDriveFileId);
    if (post.normalDriveFileId) allowedDriveVideoIds.add(post.normalDriveFileId);
    if (post.longDriveFileId) allowedDriveVideoIds.add(post.longDriveFileId);
  }
}
for (const cfg of Object.values(editorPlans)) {
  if (cfg && cfg.proxyDriveFileId) allowedDriveVideoIds.add(cfg.proxyDriveFileId);
}

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'mjayson.a@gmail.com').toLowerCase();
db.configureDefaultOwner(OWNER_EMAIL);
const TIKTOK_INIT_URL = 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/';
const TIKTOK_STATUS_URL = 'https://open.tiktokapis.com/v2/post/publish/status/fetch/';
const TIKTOK_TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const TIKTOK_USER_INFO_URL = 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name';
const DEFAULT_REDIRECT_URI = 'https://monocerum.github.io/ai-product-video-agent/';
const MIN_CHUNK_SIZE = 5 * 1024 * 1024;
const MAX_SINGLE_CHUNK_SIZE = 64 * 1024 * 1024;
const MULTIPART_CHUNK_SIZE = 10 * 1024 * 1024;
const MAX_STREAM_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB (well under Cloud Run's 32 MiB response cap)

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));

// ---- Single Source of Truth Allowlist (Firestore: /allowed_users/<lowercase_email>) ----

const SESSION_COOKIE_NAME = '__session';
const SESSION_MAX_AGE_MS = 5 * 24 * 60 * 60 * 1000; // 5 days
const ALLOWLIST_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes to minimize Firestore Enterprise read units
const allowlistCache = new Map(); // email -> { allowed, role, expiresAt }

function isFirestoreQuotaError(err) {
  if (!err) return false;
  const code = err.code;
  const msg = String(err.details || err.message || '');
  return (
    code === 8 ||
    code === 'resource-exhausted' ||
    /RESOURCE_EXHAUSTED|Quota limit exceeded|cannot exceed free quota limits/i.test(msg)
  );
}

// Bounded 64 MiB LRU cache for binary images (eliminates repeated Firestore Enterprise 4 KiB read-unit charges)
const IMAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const imageAssetCache = new Map(); // key -> { ownerEmail, mimeType, buffer, downloadName, bytes }
let imageCacheBytes = 0;

function getCachedImage(key) {
  const entry = imageAssetCache.get(key);
  if (!entry) return null;
  // Refresh LRU order
  imageAssetCache.delete(key);
  imageAssetCache.set(key, entry);
  return entry;
}

function setCachedImage(key, entry) {
  const existing = imageAssetCache.get(key);
  if (existing) {
    imageCacheBytes -= existing.bytes;
    imageAssetCache.delete(key);
  }
  const bytes = entry.buffer ? entry.buffer.length : 0;
  if (bytes <= 0 || bytes > IMAGE_CACHE_MAX_BYTES / 2) return;
  while (imageCacheBytes + bytes > IMAGE_CACHE_MAX_BYTES && imageAssetCache.size > 0) {
    const oldestKey = imageAssetCache.keys().next().value;
    const oldest = imageAssetCache.get(oldestKey);
    imageCacheBytes -= oldest ? oldest.bytes : 0;
    imageAssetCache.delete(oldestKey);
  }
  imageAssetCache.set(key, { ...entry, bytes });
  imageCacheBytes += bytes;
}

function evictCachedImagesByPrefix(prefix) {
  for (const [k, v] of imageAssetCache.entries()) {
    if (k.startsWith(prefix)) {
      imageCacheBytes -= v.bytes;
      imageAssetCache.delete(k);
    }
  }
}

// Short-lived per-user list caches (invalidated immediately on any write/delete)
const jobsListCache = new Map(); // email -> { jobs, expiresAt }
const scenesListCache = new Map(); // email -> { scenes, expiresAt }

function invalidateUserJobsCache(email) {
  if (email) jobsListCache.delete(email);
}

function invalidateUserScenesCache(email) {
  if (email) scenesListCache.delete(email);
}

async function getAllowlistRecord(email, { bypassCache = false } = {}) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return { allowed: false, role: null };
  const now = Date.now();
  const cached = allowlistCache.get(normalized);
  if (!bypassCache && cached && cached.expiresAt > now) {
    return { allowed: cached.allowed, role: cached.role };
  }
  try {
    const row = await db.getAllowedUser(normalized);
    const allowed = Boolean(row && row.enabled !== false);
    const role = allowed ? String(row.role || 'viewer').toLowerCase() : null;
    allowlistCache.set(normalized, { allowed, role, expiresAt: now + ALLOWLIST_CACHE_TTL_MS });
    return { allowed, role };
  } catch (err) {
    if (isFirestoreQuotaError(err) && cached && cached.allowed) {
      return { allowed: cached.allowed, role: cached.role };
    }
    throw err;
  }
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return '';
}

let cachedSessionSecretPromise = null;

async function getSessionSecret() {
  if (cachedSessionSecretPromise) return cachedSessionSecretPromise;
  cachedSessionSecretPromise = (async () => {
    const existingObj = await db.getInternalValue('session_secret');
    const existing = existingObj?.key;
    if (typeof existing === 'string' && existing.length >= 32) {
      return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    await db.setInternalValue('session_secret', {
      key: generated,
      createdAt: new Date().toISOString(),
    });
    return generated;
  })().catch((err) => {
    cachedSessionSecretPromise = null;
    throw err;
  });
  return cachedSessionSecretPromise;
}

async function signSessionToken(payloadObj) {
  const secret = await getSessionSecret();
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

async function verifySignedSessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payloadB64, sig] = token.split('.', 2);
  if (!payloadB64 || !sig) return null;
  const secret = await getSessionSecret();
  const expected = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
  return parsed;
}

function buildSessionCookieHeader(value, maxAgeSec, req) {
  const isSecure = Boolean(process.env.K_SERVICE || req.secure || req.headers['x-forwarded-proto'] === 'https');
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

async function authenticateRequest(req, { bypassCache = false } = {}) {
  const authHeader = req.headers.authorization || '';
  let decoded = null;
  if (authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7).trim();
    if (idToken) {
      decoded = await adminAuth.verifyIdToken(idToken);
    }
  } else {
    const sessionCookie = readCookie(req, SESSION_COOKIE_NAME);
    if (sessionCookie) {
      decoded = await verifySignedSessionToken(sessionCookie);
    }
  }
  if (!decoded) {
    const err = new Error('Please sign in with Google first.');
    err.status = 401;
    throw err;
  }
  const email = (decoded.email || '').trim().toLowerCase();
  if (!decoded.email_verified || !email) {
    const err = new Error('A verified Google email is required.');
    err.status = 403;
    throw err;
  }
  const record = await getAllowlistRecord(email, { bypassCache });
  if (!record.allowed) {
    const err = new Error('You do not have permission to access this page.');
    err.status = 403;
    throw err;
  }
  return { decoded, email, role: record.role };
}

async function requireAllowedUser(req, res, next) {
  try {
    req.studioAuth = await authenticateRequest(req);
    return next();
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      return res.status(503).json({
        quotaExceeded: true,
        error: 'Daily free-tier database read quota reached. Your access has not changed — wait for the daily reset or upgrade the project.',
      });
    }
    const status = err.status || 401;
    if (status === 401) {
      res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0, req));
    }
    return res.status(status).json({ error: err.message || 'Authentication required.' });
  }
}

// Public Firebase Web SDK config (safe client config needed before Google Sign-In)
app.get('/firebase-applet-config.json', (_req, res) => {
  res.json(firebaseConfig);
});

// Exchange verified Firebase Google ID token for an HttpOnly HMAC session cookie after allowlist check
app.post('/api/auth/session', async (req, res) => {
  let verifiedEmail = null;
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ allowed: false, error: 'Missing Google sign-in token.' });
    }
    const idToken = authHeader.slice(7).trim();
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = (decoded.email || '').trim().toLowerCase();
    verifiedEmail = email || null;
    if (!decoded.email_verified || !email) {
      res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0, req));
      return res.status(403).json({
        allowed: false,
        email: email || null,
        error: 'A verified Google email is required.',
      });
    }
    const record = await getAllowlistRecord(email, { bypassCache: false });
    if (!record.allowed) {
      res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0, req));
      return res.status(403).json({
        allowed: false,
        email,
        error: 'You do not have permission to access this page.',
      });
    }
    const sessionToken = await signSessionToken({
      uid: decoded.uid,
      email,
      email_verified: true,
      exp: Date.now() + SESSION_MAX_AGE_MS,
    });
    res.setHeader(
      'Set-Cookie',
      buildSessionCookieHeader(sessionToken, Math.floor(SESSION_MAX_AGE_MS / 1000), req)
    );
    return res.json({
      allowed: true,
      email,
      role: record.role,
    });
  } catch (err) {
    console.error('Auth session error:', err);
    if (isFirestoreQuotaError(err)) {
      return res.status(503).json({
        allowed: false,
        quotaExceeded: true,
        email: verifiedEmail,
        error: 'Daily free-tier database read quota reached. Your email still has access — please wait for the daily reset or upgrade the project.',
      });
    }
    res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0, req));
    return res.status(401).json({ allowed: false, error: 'Invalid or expired sign-in token.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0, req));
  return res.json({ ok: true });
});

// Catalog data (allowlisted users only)
app.get('/api/catalog/preview', requireAllowedUser, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    products: initialCatalog,
    editorSlugs: Object.keys(editorPlans),
    ownerEmailConfigured: Boolean(OWNER_EMAIL),
  });
});

// Board products stored in PostgreSQL
app.get('/api/products', requireAllowedUser, async (req, res) => {
  try {
    const ownerId = String(req.studioAuth.decoded?.uid || req.studioAuth.email);
    let docs = await db.listProductsByOwner(ownerId);

    const existingSlugs = new Set(docs.map((d) => d.slug));
    let seededAny = false;
    for (const item of initialCatalog) {
      const slug = String(item.slug || item.id || '').trim();
      if (!slug || existingSlugs.has(slug)) continue;
      const docId = `${ownerId}_${slug}`;
      await db.upsertProductDoc(docId, ownerId, slug, {
        ...item,
        ownerId,
        slug,
        updatedAt: new Date().toISOString(),
      });
      existingSlugs.add(slug);
      seededAny = true;
    }
    if (seededAny) {
      docs = await db.listProductsByOwner(ownerId);
    }

    const orderMap = new Map(initialCatalog.map((c, idx) => [c.slug || c.id, idx]));
    docs.sort((a, b) => {
      const ia = orderMap.has(a.slug) ? orderMap.get(a.slug) : 999;
      const ib = orderMap.has(b.slug) ? orderMap.get(b.slug) : 999;
      return ia - ib || String(a.name || '').localeCompare(String(b.name || ''));
    });

    res.setHeader('Cache-Control', 'no-store');
    return res.json({ products: docs });
  } catch (err) {
    console.error('List products error:', err);
    return res.status(500).json({ error: 'Failed to load products.' });
  }
});

app.patch('/api/products/:docId', requireAllowedUser, async (req, res) => {
  try {
    const ownerId = String(req.studioAuth.decoded?.uid || req.studioAuth.email);
    const docId = String(req.params.docId || '').trim();
    if (!docId || docId.length > 200) {
      return res.status(400).json({ error: 'Invalid product ID.' });
    }
    const existing = await db.getProductByDocId(docId);
    const patch = req.body && typeof req.body === 'object' ? { ...req.body } : {};
    delete patch._docId;
    delete patch.ownerId;

    if (existing) {
      if (existing.ownerId !== ownerId) {
        return res.status(403).json({ error: 'You do not have permission to update this product.' });
      }
      const updated = await db.patchProductDoc(docId, patch);
      return res.json({ ok: true, product: updated });
    }

    const slug = String(patch.slug || docId.replace(`${ownerId}_`, '') || '').trim();
    if (!slug) {
      return res.status(400).json({ error: 'Missing product slug.' });
    }
    const created = await db.upsertProductDoc(docId, ownerId, slug, {
      ...patch,
      ownerId,
      slug,
      updatedAt: new Date().toISOString(),
    });
    return res.json({ ok: true, product: created });
  } catch (err) {
    console.error('Update product error:', err);
    return res.status(500).json({ error: 'Failed to save product changes.' });
  }
});

// Editor plans & proxy metadata for a product slug (allowlisted users only)
app.get('/api/editor/plans/:slug', requireAllowedUser, (req, res) => {
  const slug = String(req.params.slug || '');
  if (!/^[a-z0-9_-]+$/.test(slug) || !editorPlans[slug]) {
    return res.status(404).json({ error: 'Editor plan not found for this product.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.json(editorPlans[slug]);
});

// Direct native thumbnail serve/download (local bundled or R2-uploaded; allowlisted users only)
app.get('/api/thumbnails/:slug/:filename', requireAllowedUser, async (req, res) => {
  const slug = String(req.params.slug || '');
  const filename = String(req.params.filename || '');
  if (!/^[a-z0-9_-]+$/.test(slug) || !/^[A-Za-z0-9_.-]+\.(jpe?g|png|webp)$/i.test(filename)) {
    return res.status(400).json({ error: 'Invalid thumbnail path.' });
  }
  const filePath = path.join(__dirname, 'public', 'media', 'thumbnails', slug, filename);
  if (fs.existsSync(filePath)) {
    const ext = path.extname(filename).toLowerCase();
    const mime =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }
    return res.sendFile(filePath);
  }
  try {
    const obj = await r2.getImageObject(`thumbnails/${slug}/${filename}`);
    if (!obj) {
      return res.status(404).json({ error: 'Thumbnail not found.' });
    }
    res.setHeader('Content-Type', obj.mimeType || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }
    return res.send(obj.buffer);
  } catch (err) {
    console.error('Thumbnail R2 fetch error:', err);
    return res.status(404).json({ error: 'Thumbnail not found.' });
  }
});

// Upload a custom thumbnail to Cloudflare R2 (allowlisted users only)
app.post('/api/thumbnails/:slug/upload', requireAllowedUser, async (req, res) => {
  try {
    const slug = String(req.params.slug || '');
    if (!/^[a-z0-9_-]+$/.test(slug)) {
      return res.status(400).json({ error: 'Invalid product slug.' });
    }
    const rawName = String(req.body?.filename || 'thumbnail.jpg');
    const mimeType = String(req.body?.mimeType || 'image/jpeg').toLowerCase();
    const dataBase64 = String(req.body?.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!dataBase64) {
      return res.status(400).json({ error: 'Missing image data.' });
    }
    const allowedMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
    if (!allowedMimes.has(mimeType)) {
      return res.status(400).json({ error: 'Only JPG, PNG, and WebP images are supported.' });
    }
    const buffer = Buffer.from(dataBase64, 'base64');
    if (!buffer.length || buffer.length > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'Image must be under 10 MB.' });
    }
    const ext =
      mimeType === 'image/png' ? '.png' : mimeType === 'image/webp' ? '.webp' : '.jpg';
    const stem =
      rawName
        .replace(/\.[^.]+$/, '')
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 60) || 'thumb';
    const safeFilename = `${stem}_${Date.now()}${ext}`;
    await r2.putImageObject(`thumbnails/${slug}/${safeFilename}`, mimeType, buffer);
    const url = `/api/thumbnails/${slug}/${safeFilename}`;
    return res.status(201).json({
      filename: safeFilename,
      imageUrl: url,
      downloadUrl: url,
    });
  } catch (err) {
    console.error('Thumbnail upload error:', err);
    return res.status(500).json({ error: err?.message || 'Failed to upload thumbnail.' });
  }
});

function buildBoundedRangeHeader(rawRange) {
  if (!rawRange || typeof rawRange !== 'string') {
    return `bytes=0-${MAX_STREAM_CHUNK_BYTES - 1}`;
  }
  const m = rawRange.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) {
    return `bytes=0-${MAX_STREAM_CHUNK_BYTES - 1}`;
  }
  const [, startStr, endStr] = m;
  if (!startStr && endStr) {
    const suffix = Math.min(Number(endStr), MAX_STREAM_CHUNK_BYTES);
    return `bytes=-${Math.max(1, suffix)}`;
  }
  const start = Math.max(0, Number(startStr || 0));
  const maxEnd = start + MAX_STREAM_CHUNK_BYTES - 1;
  const end = endStr ? Math.min(Number(endStr), maxEnd) : maxEnd;
  return `bytes=${start}-${Math.max(start, end)}`;
}

// Stream allowlisted Google Drive MP4s in bounded <= 4 MiB HTTP 206 chunks (allowlisted users only)
app.get('/api/videos/stream/:driveFileId', requireAllowedUser, async (req, res) => {
  const driveFileId = String(req.params.driveFileId || '');
  if (!/^[A-Za-z0-9_-]+$/.test(driveFileId)) {
    return res.status(404).json({ error: 'Video not found.' });
  }
  let isAllowed = allowedDriveVideoIds.has(driveFileId);
  if (!isAllowed) {
    try {
      const ownerId = String(req.studioAuth.decoded?.uid || req.studioAuth.email);
      const userProducts = await db.listProductsByOwner(ownerId);
      for (const prod of userProducts) {
        for (const post of prod.posts || []) {
          if (
            post.driveFileId === driveFileId ||
            post.shortDriveFileId === driveFileId ||
            post.normalDriveFileId === driveFileId ||
            post.longDriveFileId === driveFileId
          ) {
            isAllowed = true;
            allowedDriveVideoIds.add(driveFileId);
            break;
          }
        }
        if (isAllowed) break;
      }
    } catch (_err) {
      // fall through to 404
    }
  }
  if (!isAllowed) {
    return res.status(404).json({ error: 'Video not found.' });
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const boundedRange = buildBoundedRangeHeader(req.headers.range);
    const driveUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveFileId)}&export=download&confirm=t`;
    const upstream = await fetch(driveUrl, {
      headers: { Range: boundedRange },
      redirect: 'follow',
      signal: controller.signal,
    });

    if (upstream.status === 416) {
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      return res.status(416).end();
    }

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).json({ error: `Upstream video error (HTTP ${upstream.status}).` });
    }

    const contentType = upstream.headers.get('content-type') || 'video/mp4';
    if (contentType.includes('text/html')) {
      return res.status(502).json({ error: 'Video is not publicly streamable from Drive.' });
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      return res.end();
    }
    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    return nodeStream.pipe(res);
  } catch (err) {
    if (controller.signal.aborted) return;
    console.error('Video stream error:', err);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Could not stream video.' });
    }
  }
});

// ---- Owner Auth & Server-Only TikTok Token Store (/tiktok_accounts) ----

async function verifyOwner(req) {
  const { decoded, role } = await authenticateRequest(req, { bypassCache: true });
  if (role !== 'owner') {
    const err = new Error('Only workspace owners can manage TikTok accounts or upload drafts.');
    err.status = 403;
    throw err;
  }
  return decoded;
}

function normalizeAccountId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!cleaned || cleaned === 'config') return '';
  return cleaned;
}

async function getTikTokAppConfig() {
  const data = (await db.getTikTokAccountDoc('config')) || {};
  return {
    clientKey: data.clientKey || process.env.TIKTOK_CLIENT_KEY || '',
    clientSecret: data.clientSecret || process.env.TIKTOK_CLIENT_SECRET || '',
  };
}

async function getTikTokAccountRecord(account) {
  const acctId = normalizeAccountId(account);
  if (!acctId) return null;
  const data = (await db.getTikTokAccountDoc(acctId)) || {};
  const suffix = `_${acctId.toUpperCase()}`;
  const accessToken = data.accessToken || process.env[`TIKTOK_ACCESS_TOKEN${suffix}`] || '';
  const refreshToken = data.refreshToken || process.env[`TIKTOK_REFRESH_TOKEN${suffix}`] || '';
  const expiresAt = Number(data.expiresAt || process.env[`TIKTOK_TOKEN_EXPIRES_AT${suffix}`] || 0);
  const displayName = data.displayName || process.env[`TIKTOK_DISPLAY_NAME${suffix}`] || '';
  if (!accessToken && !refreshToken) return null;
  return { account: acctId, accessToken, refreshToken, expiresAt, displayName };
}

async function fetchTikTokDisplayName(accessToken) {
  try {
    const resp = await fetch(TIKTOK_USER_INFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!resp.ok) return '';
    const json = await resp.json();
    return (json?.data?.user?.display_name || '').trim();
  } catch {
    return '';
  }
}

async function saveTikTokAccountRecord(acctId, fields) {
  await db.upsertTikTokAccountDoc(acctId, {
    kind: 'account',
    ownerEmail: OWNER_EMAIL,
    account: acctId,
    ...fields,
    updatedAt: new Date().toISOString(),
  });
}

async function ensureValidTikTokAccessToken(account, forceRefresh = false) {
  const acctId = normalizeAccountId(account);
  const record = await getTikTokAccountRecord(acctId);
  if (!record) return { accessToken: '', displayName: '' };

  const nowSec = Math.floor(Date.now() / 1000);
  const needsRefresh =
    forceRefresh ||
    !record.accessToken ||
    (record.expiresAt > 0 && record.expiresAt <= nowSec + 60);

  if (!needsRefresh) {
    return { accessToken: record.accessToken, displayName: record.displayName };
  }

  const { clientKey, clientSecret } = await getTikTokAppConfig();
  if (!record.refreshToken || !clientKey || !clientSecret) {
    return { accessToken: forceRefresh ? '' : record.accessToken, displayName: record.displayName };
  }

  const resp = await fetch(TIKTOK_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: record.refreshToken,
    }),
  });
  const tokenJson = await resp.json();
  if (!tokenJson.access_token) {
    console.error(`TikTok refresh failed for account ${acctId}:`, tokenJson.error || resp.status);
    return { accessToken: forceRefresh ? '' : record.accessToken, displayName: record.displayName };
  }

  const nextAccess = tokenJson.access_token;
  const nextRefresh = tokenJson.refresh_token || record.refreshToken;
  const nextExpiresAt =
    typeof tokenJson.expires_in === 'number' && tokenJson.expires_in > 0
      ? nowSec + Math.floor(tokenJson.expires_in)
      : record.expiresAt;
  const fetchedName = (await fetchTikTokDisplayName(nextAccess)) || record.displayName;

  await saveTikTokAccountRecord(acctId, {
    accessToken: nextAccess,
    refreshToken: nextRefresh,
    expiresAt: nextExpiresAt,
    displayName: fetchedName,
  });

  return { accessToken: nextAccess, displayName: fetchedName };
}

function getTikTokCallbackUrl(req) {
  const proto = process.env.K_SERVICE
    ? 'https'
    : String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
  if (!host) return DEFAULT_REDIRECT_URI;
  return `${proto}://${host}/api/tiktok/callback`;
}

async function signTikTokOAuthState(acctId) {
  const secret = await getSessionSecret();
  const exp = Math.floor(Date.now() / 1000) + 15 * 60;
  const payload = `${acctId}.${exp}`;
  const sig = crypto.createHmac('sha256', secret).update(`tiktok_oauth:${payload}`).digest('hex').slice(0, 32);
  return `${payload}.${sig}`;
}

async function verifyTikTokOAuthState(stateRaw) {
  const parts = String(stateRaw || '').trim().split('.');
  if (parts.length !== 3) return null;
  const [acctId, expStr, sig] = parts;
  if (!/^[a-z0-9_-]{1,16}$/i.test(acctId) || !/^\d+$/.test(expStr)) return null;
  const exp = Number(expStr);
  if (exp < Math.floor(Date.now() / 1000)) return null;
  const secret = await getSessionSecret();
  const expected = crypto.createHmac('sha256', secret).update(`tiktok_oauth:${acctId}.${expStr}`).digest('hex').slice(0, 32);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  return normalizeAccountId(acctId);
}

async function buildTikTokStatusPayload(req = null) {
  const { clientKey, clientSecret } = await getTikTokAppConfig();
  const hasClientCredentials = Boolean(clientKey && clientSecret);
  const docs = await db.listTikTokAccountDocs();
  const accountMap = new Map();

  for (const row of docs) {
    if (row.id === 'config') continue;
    const d = row.data || {};
    accountMap.set(row.id, {
      account: row.id,
      displayName: d.displayName || `Account ${row.id}`,
      connected: Boolean(d.accessToken || d.refreshToken),
      hasRefreshToken: Boolean(d.refreshToken),
      expiresAt: Number(d.expiresAt || 0),
      updatedAt: d.updatedAt || '',
    });
  }

  // Ensure default 3 slots always appear cleanly in UI
  const defaultNames = { '1': 'Armando', '2': 'Jayson', '3': 'Mary Jane' };
  for (const slot of ['1', '2', '3']) {
    if (!accountMap.has(slot)) {
      const envRec = await getTikTokAccountRecord(slot);
      accountMap.set(slot, {
        account: slot,
        displayName: envRec?.displayName || defaultNames[slot],
        connected: Boolean(envRec),
        hasRefreshToken: Boolean(envRec?.refreshToken),
        expiresAt: Number(envRec?.expiresAt || 0),
        updatedAt: '',
      });
    }
  }

  const accounts = Array.from(accountMap.values()).sort((a, b) =>
    a.account.localeCompare(b.account, undefined, { numeric: true })
  );
  const connectedCount = accounts.filter((a) => a.connected).length;
  const callbackUrl = req ? getTikTokCallbackUrl(req) : DEFAULT_REDIRECT_URI;
  const authorizeUrl = clientKey
    ? `https://www.tiktok.com/v2/auth/authorize/?client_key=${encodeURIComponent(clientKey)}&scope=${encodeURIComponent('user.info.basic,video.upload')}&response_type=code&redirect_uri=${encodeURIComponent(callbackUrl)}`
    : '';
  const authorizeUrls = {};
  if (authorizeUrl) {
    for (const acc of accounts) {
      const signedState = await signTikTokOAuthState(acc.account);
      authorizeUrls[acc.account] = `${authorizeUrl}&state=${encodeURIComponent(signedState)}`;
    }
  }

  return {
    ok: true,
    hasClientCredentials,
    authorizeUrl,
    authorizeUrls,
    callbackUrl,
    connectedCount,
    totalAccounts: accounts.length,
    accounts,
  };
}

function computeChunkPlan(videoSize) {
  if (videoSize <= MAX_SINGLE_CHUNK_SIZE) {
    return { chunkSize: videoSize, totalChunks: 1 };
  }
  let chunkSize = MULTIPART_CHUNK_SIZE;
  if (Math.floor(videoSize / chunkSize) < 2) {
    chunkSize = Math.max(MIN_CHUNK_SIZE, Math.min(MULTIPART_CHUNK_SIZE, Math.floor(videoSize / 2)));
  }
  let totalChunks = Math.max(1, Math.floor(videoSize / chunkSize));
  if (totalChunks > 1000) {
    chunkSize = Math.min(MAX_SINGLE_CHUNK_SIZE, Math.ceil(videoSize / 1000));
    totalChunks = Math.max(1, Math.floor(videoSize / chunkSize));
  }
  return { chunkSize, totalChunks };
}

// Get non-secret TikTok connection status for signed-in owner
app.get('/api/tiktok/status', async (req, res) => {
  try {
    await verifyOwner(req);
    const payload = await buildTikTokStatusPayload(req);
    return res.json(payload);
  } catch (err) {
    const status = err.status || 401;
    return res.status(status).json({ error: err.message || 'Unauthorized.' });
  }
});

// Automatic 1-tap TikTok OAuth v2 callback (exchanges code & persists tokens straight into PostgreSQL)
app.get('/api/tiktok/callback', async (req, res) => {
  const errCode = String(req.query?.error || '').trim();
  const errDesc = String(req.query?.error_description || '').trim();
  if (errCode) {
    const msg = errDesc || errCode;
    return res.redirect(`/?tiktok_error=${encodeURIComponent(msg)}`);
  }

  const authCode = String(req.query?.code || '').trim();
  const stateRaw = String(req.query?.state || '').trim();
  if (!authCode || !stateRaw) {
    return res.redirect(`/?tiktok_error=${encodeURIComponent('Missing TikTok authorization code or state.')}`);
  }

  try {
    const acctId = await verifyTikTokOAuthState(stateRaw);
    if (!acctId) {
      return res.redirect(`/?tiktok_error=${encodeURIComponent('TikTok authorization link expired. Please tap Reconnect again.')}`);
    }

    const { clientKey, clientSecret } = await getTikTokAppConfig();
    if (!clientKey || !clientSecret) {
      return res.redirect(`/?tiktok_error=${encodeURIComponent('TikTok Client Key/Secret not configured.')}`);
    }

    const callbackUrl = getTikTokCallbackUrl(req);
    const tokenResp = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        code: authCode,
        grant_type: 'authorization_code',
        redirect_uri: callbackUrl,
      }),
    });
    const tokenJson = await tokenResp.json();
    if (!tokenJson.access_token) {
      const errMsg = tokenJson.error_description || tokenJson.error || 'TikTok code exchange failed.';
      console.error(`TikTok callback exchange failed for account ${acctId}:`, errMsg);
      return res.redirect(`/?tiktok_error=${encodeURIComponent(errMsg)}`);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const defaultNames = { '1': 'Armando', '2': 'Jayson', '3': 'Mary Jane' };
    const displayName = (await fetchTikTokDisplayName(tokenJson.access_token)) || defaultNames[acctId] || `Account ${acctId}`;
    await saveTikTokAccountRecord(acctId, {
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || '',
      expiresAt: typeof tokenJson.expires_in === 'number' ? nowSec + Math.floor(tokenJson.expires_in) : 0,
      displayName,
    });

    return res.redirect(`/?tiktok_connected=${encodeURIComponent(acctId)}&tiktok_name=${encodeURIComponent(displayName)}`);
  } catch (err) {
    console.error('TikTok callback error:', err);
    return res.redirect(`/?tiktok_error=${encodeURIComponent(err.message || 'TikTok connection failed.')}`);
  }
});

// Bulk-import TikTok credentials from pasted .env lines into server-only Firestore
app.post('/api/tiktok/import-env', async (req, res) => {
  try {
    await verifyOwner(req);
    const rawEnvText = String(req.body?.rawEnvText || '');
    if (!rawEnvText.trim()) {
      return res.status(400).json({ error: 'Paste your TIKTOK_* lines from .env first.' });
    }

    const parsed = {};
    for (const rawLine of rawEnvText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const eqIdx = line.indexOf('=');
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
        val = val.slice(1, -1);
      }
      if (key.startsWith('TIKTOK_') && val) {
        parsed[key] = val;
      }
    }

    if (Object.keys(parsed).length === 0) {
      return res.status(400).json({ error: 'No TIKTOK_* keys found in the pasted text.' });
    }

    if (parsed.TIKTOK_CLIENT_KEY || parsed.TIKTOK_CLIENT_SECRET) {
      const appCfg = {};
      if (parsed.TIKTOK_CLIENT_KEY) appCfg.clientKey = parsed.TIKTOK_CLIENT_KEY;
      if (parsed.TIKTOK_CLIENT_SECRET) appCfg.clientSecret = parsed.TIKTOK_CLIENT_SECRET;
      await db.upsertTikTokAccountDoc('config', {
        kind: 'app_config',
        ownerEmail: OWNER_EMAIL,
        ...appCfg,
        updatedAt: new Date().toISOString(),
      });
    }

    const acctIds = new Set();
    for (const key of Object.keys(parsed)) {
      const m = key.match(/^TIKTOK_(?:ACCESS_TOKEN|REFRESH_TOKEN|TOKEN_EXPIRES_AT|DISPLAY_NAME)_([A-Z0-9_-]+)$/);
      if (m) acctIds.add(m[1].toLowerCase());
    }

    const defaultNames = { '1': 'Armando', '2': 'Jayson', '3': 'Mary Jane' };
    for (const acctId of acctIds) {
      const suf = `_${acctId.toUpperCase()}`;
      const fields = {};
      if (parsed[`TIKTOK_ACCESS_TOKEN${suf}`]) fields.accessToken = parsed[`TIKTOK_ACCESS_TOKEN${suf}`];
      if (parsed[`TIKTOK_REFRESH_TOKEN${suf}`]) fields.refreshToken = parsed[`TIKTOK_REFRESH_TOKEN${suf}`];
      if (parsed[`TIKTOK_TOKEN_EXPIRES_AT${suf}`] && /^\d+$/.test(parsed[`TIKTOK_TOKEN_EXPIRES_AT${suf}`])) {
        fields.expiresAt = Number(parsed[`TIKTOK_TOKEN_EXPIRES_AT${suf}`]);
      }
      let displayName = parsed[`TIKTOK_DISPLAY_NAME${suf}`] || '';
      if (!displayName && fields.accessToken) {
        displayName = await fetchTikTokDisplayName(fields.accessToken);
      }
      if (displayName || defaultNames[acctId]) {
        fields.displayName = displayName || defaultNames[acctId];
      }
      await saveTikTokAccountRecord(acctId, fields);
    }

    const statusPayload = await buildTikTokStatusPayload();
    return res.json({ ...statusPayload, importedAccounts: acctIds.size });
  } catch (err) {
    console.error('Import TikTok env error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Failed to save credentials.' });
  }
});

// Exchange a one-time TikTok OAuth authorization code for a single account slot
app.post('/api/tiktok/connect-code', async (req, res) => {
  try {
    await verifyOwner(req);
    const acctId = normalizeAccountId(req.body?.account);
    const rawCode = String(req.body?.authCode || '').trim();
    const redirectUri = String(req.body?.redirectUri || DEFAULT_REDIRECT_URI).trim();
    if (!acctId || !rawCode) {
      return res.status(400).json({ error: 'Account slot and authorization code are required.' });
    }
    const { clientKey, clientSecret } = await getTikTokAppConfig();
    if (!clientKey || !clientSecret) {
      return res.status(400).json({ error: 'Save TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET first.' });
    }

    const code = decodeURIComponent(rawCode);
    const resp = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
    });
    const tokenJson = await resp.json();
    if (!tokenJson.access_token) {
      return res.status(400).json({
        error: tokenJson.error_description || tokenJson.error || 'TikTok code exchange failed.',
      });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const displayName = await fetchTikTokDisplayName(tokenJson.access_token);
    await saveTikTokAccountRecord(acctId, {
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || '',
      expiresAt:
        typeof tokenJson.expires_in === 'number' && tokenJson.expires_in > 0
          ? nowSec + Math.floor(tokenJson.expires_in)
          : 0,
      displayName: displayName || `Account ${acctId}`,
    });

    const statusPayload = await buildTikTokStatusPayload();
    return res.json(statusPayload);
  } catch (err) {
    console.error('Connect TikTok code error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Failed to connect account.' });
  }
});

// Serialize TikTok draft uploads on the server so concurrent requests don't OOM the 512Mi container or race on product patches
let tiktokUploadChain = Promise.resolve();
function runSerializedTikTokUpload(fn) {
  const run = tiktokUploadChain.then(fn, fn);
  tiktokUploadChain = run.catch(() => {});
  return run;
}

const tiktokUploadJobs = new Map();
function pruneOldUploadJobs() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, job] of tiktokUploadJobs.entries()) {
    if ((job.updatedAt || job.startedAt || 0) < cutoff) {
      tiktokUploadJobs.delete(id);
    }
  }
}

app.get('/api/tiktok/upload-draft/:jobId', async (req, res) => {
  try {
    const caller = await verifyOwner(req);
    const jobId = String(req.params.jobId || '').trim();
    const job = tiktokUploadJobs.get(jobId);
    if (!job || job.ownerUid !== caller.uid) {
      return res.status(404).json({ error: 'Upload job not found.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      jobId: job.id,
      status: job.status,
      result: job.result || null,
      error: job.error || null,
      code: job.code || null,
    });
  } catch (err) {
    return res.status(err.status || 401).json({ error: err.message || 'Unauthorized' });
  }
});

// Authenticated real TikTok Draft Upload endpoint (streams MP4 from Drive -> TikTok Inbox)
app.post('/api/tiktok/upload-draft', async (req, res) => {
  try {
    const caller = await verifyOwner(req);
    const { productDocId, postId, account, driveFileId, durationKey, async: isAsync } = req.body || {};
    const acctId = normalizeAccountId(account);
    const cutKey = ['short', 'normal', 'long'].includes(String(durationKey || '').toLowerCase())
      ? String(durationKey).toLowerCase()
      : 'normal';

    if (!productDocId || !postId || !acctId || !driveFileId) {
      return res.status(400).json({ error: 'Missing required fields (productDocId, postId, account, driveFileId).' });
    }
    if (!/^[A-Za-z0-9_-]+$/.test(String(driveFileId))) {
      return res.status(400).json({ error: 'Invalid Drive video ID.' });
    }

    // Verify caller owns the target product document in PostgreSQL
    const existingProduct = await db.getProductByDocId(String(productDocId));
    if (!existingProduct || existingProduct.ownerId !== caller.uid) {
      return res.status(403).json({ error: 'You do not have permission to update this product.' });
    }

    // Allow either static catalog IDs or any Drive ID belonging to this owned product
    const targetFileId = String(driveFileId);
    const belongsToProduct = (existingProduct.posts || []).some((p) =>
      [p.driveFileId, p.shortDriveFileId, p.normalDriveFileId, p.longDriveFileId].includes(targetFileId)
    );
    if (!allowedDriveVideoIds.has(targetFileId) && !belongsToProduct) {
      return res.status(400).json({ error: 'Unrecognized Drive video ID.' });
    }

    const executeUpload = () => runSerializedTikTokUpload(async () => {
      let { accessToken, displayName } = await ensureValidTikTokAccessToken(acctId, false);
      if (!accessToken) {
        return {
          status: 409,
          body: {
            code: 'tiktok_not_connected',
            error: `Account ${acctId} is not connected yet. Open "TikTok Accounts" in the top bar to connect it.`,
          },
        };
      }

      // Download MP4 from Google Drive
      const driveUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(targetFileId)}&export=download&confirm=t`;
      const fileResp = await fetch(driveUrl, { redirect: 'follow' });
      if (!fileResp.ok) {
        return { status: 502, body: { error: `Could not fetch video from Google Drive (HTTP ${fileResp.status}).` } };
      }
      const contentType = fileResp.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        return {
          status: 502,
          body: {
            error: 'Google Drive returned a login/confirmation page instead of the MP4. Ensure the file is link-shared.',
          },
        };
      }
      const videoBuf = Buffer.from(await fileResp.arrayBuffer());
      const videoSize = videoBuf.length;
      if (videoSize <= 0) {
        return { status: 502, body: { error: 'Downloaded video from Drive was empty.' } };
      }

      const { chunkSize, totalChunks } = computeChunkPlan(videoSize);
      const initPayload = {
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: videoSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunks,
        },
      };

      const doInit = (tok) =>
        fetch(TIKTOK_INIT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tok}`,
            'Content-Type': 'application/json; charset=UTF-8',
          },
          body: JSON.stringify(initPayload),
        });

      let initResp = await doInit(accessToken);
      if (initResp.status === 401) {
        const refreshed = await ensureValidTikTokAccessToken(acctId, true);
        if (refreshed.accessToken) {
          accessToken = refreshed.accessToken;
          initResp = await doInit(accessToken);
        }
      }

      const initJson = await initResp.json();
      const errCode = initJson?.error?.code || '';
      if (!initResp.ok || (errCode && errCode !== 'ok')) {
        if (errCode === 'spam_risk_too_many_pending_share') {
          return {
            status: 429,
            body: {
              code: errCode,
              error: `TikTok inbox limit reached for ${displayName || `Account ${acctId}`} (~5 unopened draft notifications). Open TikTok → Inbox → System Notifications to clear pending drafts, then retry.`,
            },
          };
        }
        return {
          status: 502,
          body: {
            code: errCode || 'init_failed',
            error: initJson?.error?.message || `TikTok upload init failed (HTTP ${initResp.status}).`,
          },
        };
      }

      const publishId = initJson.data?.publish_id;
      const uploadUrl = initJson.data?.upload_url;
      if (!publishId || !uploadUrl) {
        return { status: 502, body: { error: 'TikTok did not return upload_url or publish_id.' } };
      }

      let offset = 0;
      for (let i = 0; i < totalChunks; i += 1) {
        const len = i === totalChunks - 1 ? videoSize - offset : chunkSize;
        const chunk = videoBuf.subarray(offset, offset + len);
        const end = offset + chunk.length - 1;
        const putResp = await fetch(uploadUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': 'video/mp4',
            'Content-Length': String(chunk.length),
            'Content-Range': `bytes ${offset}-${end}/${videoSize}`,
          },
          body: chunk,
        });
        if (![200, 201, 206].includes(putResp.status)) {
          return { status: 502, body: { error: `TikTok chunk ${i + 1}/${totalChunks} failed (HTTP ${putResp.status}).` } };
        }
        offset = end + 1;
      }

      // Quick TikTok draft status check (up to 20s / 4 checks) — chunks are already uploaded,
      // so transient HTML/5xx responses from TikTok's status CDN must never fail the upload.
      let finalStatus = 'SEND_TO_USER_INBOX';
      const deadline = Date.now() + 20_000;
      for (let attempt = 0; attempt < 4 && Date.now() < deadline; attempt += 1) {
        try {
          const stResp = await fetch(TIKTOK_STATUS_URL, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json; charset=UTF-8',
            },
            body: JSON.stringify({ publish_id: publishId }),
          });
          const rawText = await stResp.text();
          let stJson = null;
          try {
            stJson = JSON.parse(rawText);
          } catch {
            // TikTok CDN occasionally returns an HTML 502/503 page during status checks; ignore and retry
            console.warn(`TikTok status check returned non-JSON (HTTP ${stResp.status}), retrying...`);
            await new Promise((r) => setTimeout(r, 2000));
            continue;
          }
          const st = stJson?.data?.status;
          if (st) finalStatus = st;
          if (st === 'SEND_TO_USER_INBOX' || st === 'PUBLISH_COMPLETE') {
            break;
          }
          if (st === 'FAILED') {
            return { status: 502, body: { error: `TikTok processing failed: ${JSON.stringify(stJson.data)}` } };
          }
        } catch (stErr) {
          console.warn('TikTok status check error (ignored, chunks already uploaded):', stErr?.message || stErr);
        }
        await new Promise((r) => setTimeout(r, 2500));
      }

      // Re-read latest product document right before patching so concurrent edits are never clobbered
      const latestProduct = (await db.getProductByDocId(String(productDocId))) || existingProduct;
      const uploadedAt = new Date().toISOString();
      const updatedPosts = (latestProduct.posts || []).map((p) => {
        if (p.id !== postId) return p;
        const prevMap = p.draftStatuses && typeof p.draftStatuses === 'object' ? p.draftStatuses : {};
        return {
          ...p,
          draftStatus: finalStatus,
          publishId,
          draftStatuses: {
            ...prevMap,
            [cutKey]: { status: finalStatus, publishId, uploadedAt },
          },
        };
      });
      await db.patchProductDoc(String(productDocId), {
        posts: updatedPosts,
        updatedAt: uploadedAt,
      });

      return {
        status: 200,
        body: {
          ok: true,
          publishId,
          status: finalStatus,
          durationKey: cutKey,
          uploadedAt,
          displayName: displayName || `Account ${acctId}`,
        },
      };
    });

    if (isAsync) {
      pruneOldUploadJobs();
      const jobId = crypto.randomUUID();
      const job = {
        id: jobId,
        ownerUid: caller.uid,
        status: 'running',
        result: null,
        error: null,
        code: null,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      };
      tiktokUploadJobs.set(jobId, job);

      executeUpload()
        .then((result) => {
          if (result && result.status >= 200 && result.status < 300) {
            job.status = 'completed';
            job.result = result.body;
          } else {
            job.status = 'failed';
            job.error = result?.body?.error || 'Upload failed.';
            job.code = result?.body?.code || null;
          }
          job.updatedAt = Date.now();
        })
        .catch((err) => {
          console.error('Async upload draft error:', err);
          job.status = 'failed';
          job.error = err?.message || 'Upload failed.';
          job.code = err?.code || null;
          job.updatedAt = Date.now();
        });

      return res.status(202).json({ ok: true, async: true, jobId });
    }

    const result = await executeUpload();
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('Upload draft error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Upload failed.' });
  }
});

// ---- Brand Shoot Storyboard & Google Flow Prompt Generator ----

const ALLOWED_SCENE_COUNTS = new Set([1, 2, 3, 4, 6]);
const ALLOWED_DURATIONS = new Set([4, 6, 8, 10, 15]);
const SETTING_PRESETS = {
  match_thumbnail:
    'Match the exact lighting, color palette, surface texture, and background atmosphere of the primary reference image consistently across every panel.',
  cozy_desk:
    'Cohesive warm moody walnut-and-amber-lamp desk studio aesthetic on a dark gray felt desk mat with a softly blurred glowing warm desk lamp, mini plant, and dark monitor behind.',
  sunlit_cafe:
    'Warm sunlit minimalist café setting on a natural oak wood table with soft golden morning window light rays across the wood grain and creamy bokeh greenery behind.',
  minimalist_counter:
    'Bright clean minimalist lifestyle setting on a warm-white matte travertine stone kitchen counter bathed in soft crisp morning window daylight with airy bokeh cabinetry behind.',
};

function formatStoryboardTimestamp(sec) {
  const rounded = Math.round(sec * 10) / 10;
  const whole = Math.floor(rounded);
  const frac = Math.round((rounded - whole) * 10);
  const secStr = String(whole).padStart(2, '0');
  return frac === 0 ? `0:${secStr}` : `0:${secStr}.${frac}`;
}

function buildEvenSceneWindows(sceneCount, durationSec) {
  const windows = [];
  const step = durationSec / sceneCount;
  for (let i = 0; i < sceneCount; i += 1) {
    const start = i === 0 ? 0 : Math.round(i * step * 10) / 10;
    const end = i === sceneCount - 1 ? durationSec : Math.round((i + 1) * step * 10) / 10;
    windows.push({
      number: String(i + 1).padStart(2, '0'),
      startSec: start,
      endSec: end,
      labelRange: `${formatStoryboardTimestamp(start)} - ${formatStoryboardTimestamp(end)}`,
      flowRange: `00:${String(Math.floor(start)).padStart(2, '0')}${start % 1 ? `.${Math.round((start % 1) * 10)}` : ''}-00:${String(Math.floor(end)).padStart(2, '0')}${end % 1 ? `.${Math.round((end % 1) * 10)}` : ''}`,
    });
  }
  return windows;
}

function getStoryboardAspectRatio(sceneCount) {
  if (sceneCount === 1 || sceneCount === 3) return '9:16';
  return '2:3';
}

function describeGridLayout(sceneCount) {
  if (sceneCount === 1) {
    return 'EXACTLY 1 large centered tall vertical 9:16 PORTRAIT photo panel (strictly taller than wide, NEVER horizontal or landscape) with header 01 + timestamp and clean SHOT / ANGLE / ACTION / TRANSITION caption notes directly underneath the portrait photo';
  }
  if (sceneCount === 2) {
    return 'EXACTLY 2 large crisp tall vertical 9:16 PORTRAIT photo panels placed side-by-side in 1 row (2 columns x 1 row, each frame strictly tall vertical 9:16 portrait — taller than wide, NEVER horizontal or landscape), numbered 01 and 02 with timestamps at the top of each portrait frame and concise clean SHOT / ANGLE / ACTION / TRANSITION caption notes directly underneath each portrait photo';
  }
  if (sceneCount === 3) {
    return 'EXACTLY 3 stacked vertical filmstrip rows (numbered 01, 02, 03 from top to bottom) inside a tall vertical 9:16 portrait production sheet. In EACH row, place a crisp tall vertical 9:16 PORTRAIT photo frame (strictly taller than wide, NEVER horizontal or widescreen/landscape) on the LEFT side, and place its clean structured scene card (scene number, timestamp, uppercase title, and stacked SHOT / ANGLE / ACTION / TRANSITION notes) cleanly on the RIGHT side beside the portrait photo';
  }
  if (sceneCount === 4) {
    return 'EXACTLY 4 crisp tall vertical 9:16 PORTRAIT photo panels (each panel strictly taller than wide, NEVER horizontal or landscape) arranged in a balanced 2-column by 2-row portrait grid (numbered 01 through 04 with timestamps at the top of each portrait frame and concise clean SHOT / ANGLE / ACTION / TRANSITION caption notes directly underneath each portrait photo)';
  }
  return 'EXACTLY 6 crisp tall vertical 9:16 PORTRAIT photo panels (each panel strictly taller than wide, NEVER horizontal or landscape) arranged in a balanced 3-column by 2-row portrait grid (numbered 01 through 06 with timestamps at the top of each portrait frame and concise clean SHOT / ANGLE / ACTION / TRANSITION caption notes directly underneath each portrait photo)';
}

async function loadReferenceImages(rawRefs, ownerEmail) {
  if (!Array.isArray(rawRefs) || rawRefs.length === 0) {
    const err = new Error('Select at least 1 reference thumbnail or image.');
    err.status = 400;
    throw err;
  }
  if (rawRefs.length > 3) {
    const err = new Error('You can attach up to 3 reference images maximum.');
    err.status = 400;
    throw err;
  }
  const loaded = [];
  for (let i = 0; i < rawRefs.length; i += 1) {
    const item = rawRefs[i] || {};
    if (item.kind === 'thumbnail') {
      const slug = String(item.slug || '').trim();
      const filename = String(item.filename || '').trim();
      if (!/^[a-z0-9_-]+$/.test(slug) || !/^[A-Za-z0-9_.-]+\.(jpg|jpeg|png|webp)$/i.test(filename)) {
        const err = new Error(`Invalid thumbnail reference at slot ${i + 1}.`);
        err.status = 400;
        throw err;
      }
      const filePath = path.join(__dirname, 'public', 'media', 'thumbnails', slug, filename);
      if (!fs.existsSync(filePath)) {
        const err = new Error(`Thumbnail file not found: ${filename}`);
        err.status = 404;
        throw err;
      }
      const buf = fs.readFileSync(filePath);
      const ext = path.extname(filename).toLowerCase();
      const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      loaded.push({
        kind: 'thumbnail',
        slug,
        label: String(item.label || filename),
        filename,
        mimeType,
        base64: buf.toString('base64'),
      });
    } else if (item.kind === 'upload') {
      const mimeType = String(item.mimeType || 'image/jpeg').toLowerCase();
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
        const err = new Error(`Unsupported upload image type: ${mimeType}`);
        err.status = 400;
        throw err;
      }
      const b64 = String(item.base64 || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
      if (!b64 || b64.length > 8 * 1024 * 1024) {
        const err = new Error(`Uploaded image ${i + 1} is empty or too large (max ~5 MB each).`);
        err.status = 400;
        throw err;
      }
      loaded.push({
        kind: 'upload',
        slug: null,
        label: String(item.filename || `Upload ${i + 1}`),
        filename: String(item.filename || `upload_${i + 1}.jpg`),
        mimeType,
        base64: b64,
      });
    } else if (item.kind === 'saved_ref') {
      const srcJobId = String(item.jobId || '').trim();
      const refIdx = Number(item.refIndex);
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(srcJobId) || !Number.isInteger(refIdx) || refIdx < 0 || refIdx > 2) {
        const err = new Error(`Invalid saved reference image at slot ${i + 1}.`);
        err.status = 400;
        throw err;
      }
      const srcData = await db.getStoryboardJob(srcJobId);
      if (!srcData) {
        const err = new Error(`Saved reference project not found for slot ${i + 1}.`);
        err.status = 404;
        throw err;
      }
      if (srcData.ownerEmail !== ownerEmail) {
        const err = new Error('Access denied to saved reference image.');
        err.status = 403;
        throw err;
      }
      const refMeta = (Array.isArray(srcData.references) ? srcData.references : []).find(
        (r, idx) => (typeof r.index === 'number' ? r.index : idx) === refIdx
      );
      if (!refMeta) {
        const err = new Error(`Saved reference image #${refIdx + 1} not found.`);
        err.status = 404;
        throw err;
      }
      const asset = await loadStoryboardAsset(`jobs/${srcJobId}`, `ref_${refIdx}`);
      if (!asset) {
        const err = new Error(`Saved reference image #${refIdx + 1} data is missing.`);
        err.status = 404;
        throw err;
      }
      loaded.push({
        kind: refMeta.kind === 'thumbnail' ? 'thumbnail' : 'upload',
        slug: refMeta.slug || null,
        label: String(refMeta.filename || `reference_${i + 1}.jpg`),
        filename: String(refMeta.filename || `reference_${i + 1}.jpg`),
        mimeType: asset.mimeType || refMeta.mimeType || 'image/jpeg',
        base64: asset.buffer.toString('base64'),
      });
    } else {
      const err = new Error(`Unknown reference image kind at slot ${i + 1}.`);
      err.status = 400;
      throw err;
    }
  }
  return loaded;
}

async function callGeminiGenerateContent(apiKey, model, payload, timeoutMs = 60_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!resp.ok) {
      const msg = json?.error?.message || `Gemini HTTP ${resp.status}`;
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

const STALE_JOB_MS = 4 * 60 * 1000;

async function saveStoryboardAsset(r2Prefix, kind, mimeType, base64Data) {
  await r2.putImageObject(`${r2Prefix}/${kind}`, mimeType, base64Data);
  return 1;
}

async function replaceStoryboardAsset(r2Prefix, kind, _oldChunks, mimeType, base64Data) {
  await r2.putImageObject(`${r2Prefix}/${kind}`, mimeType, base64Data);
  return 1;
}

async function loadStoryboardAsset(r2Prefix, kind) {
  return r2.getImageObject(`${r2Prefix}/${kind}`);
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(message || 'Storage request timed out.');
      err.status = 504;
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function deleteAssetsSubcollection(r2Prefix) {
  return r2.deletePrefix(`${r2Prefix}/`);
}

function serializeStoryboardJob(data) {
  if (!data) return null;
  const jobId = String(data.jobId || '');
  const updatedMs = Date.parse(data.updatedAt || data.createdAt || '') || 0;
  let status = data.status || 'completed';
  let error = data.error || null;
  if (status === 'generating' && updatedMs > 0 && Date.now() - updatedMs > STALE_JOB_MS) {
    status = 'failed';
    error = 'Generation timed out on the server. Please try again.';
  }
  const versionTag = encodeURIComponent(String(data.updatedAt || data.createdAt || '1'));
  const references = (Array.isArray(data.references) ? data.references : []).map((r, i) => {
    const idx = typeof r.index === 'number' ? r.index : i;
    return {
      index: idx,
      kind: r.kind === 'thumbnail' ? 'thumbnail' : 'upload',
      slug: r.slug || null,
      filename: r.filename || `reference_${idx + 1}.jpg`,
      mimeType: r.mimeType || 'image/jpeg',
      imageUrl: `/api/storyboard/jobs/${encodeURIComponent(jobId)}/image/ref_${idx}?v=${versionTag}`,
    };
  });
  return {
    ok: status === 'completed',
    jobId,
    productSlug: data.productSlug || '',
    productName: data.productName || 'Product',
    productTitle: data.productTitle || data.productName || 'PRODUCT',
    sceneCount: Number(data.sceneCount || 3),
    durationSec: Number(data.durationSec || 8),
    setting: data.setting || 'cozy_desk',
    sceneId: data.sceneId || null,
    sceneName: data.sceneName || null,
    generateCleanHero: data.generateCleanHero !== false,
    notes: data.notes || '',
    references,
    status,
    step: data.step || status,
    stepMessage: data.stepMessage || '',
    scenes: Array.isArray(data.scenes) ? data.scenes : [],
    flowPrompt: data.flowPrompt || '',
    storyboardPrompt: data.storyboardPrompt || '',
    cleanHeroImageUrl: data.hasCleanHero
      ? `/api/storyboard/jobs/${encodeURIComponent(jobId)}/image/hero?v=${versionTag}`
      : null,
    cleanHeroMimeType: data.cleanHeroMimeType || 'image/jpeg',
    cleanSceneImageUrl: data.hasCleanScene
      ? `/api/storyboard/jobs/${encodeURIComponent(jobId)}/image/scene?v=${versionTag}`
      : null,
    cleanSceneMimeType: data.cleanSceneMimeType || 'image/jpeg',
    storyboardImageUrl: data.hasStoryboard
      ? `/api/storyboard/jobs/${encodeURIComponent(jobId)}/image/storyboard?v=${versionTag}`
      : null,
    storyboardMimeType: data.storyboardMimeType || 'image/jpeg',
    storyboardModel: data.storyboardModel || null,
    lastAdjustment: data.lastAdjustment || null,
    adjustmentSummary: data.adjustmentSummary || null,
    warning: data.warning || null,
    error,
    createdAt: data.createdAt || null,
    updatedAt: data.updatedAt || null,
    generatedAt: data.generatedAt || null,
  };
}

function serializeSavedScene(data) {
  if (!data) return null;
  const sceneId = String(data.sceneId || '');
  return {
    sceneId,
    name: data.name || 'Saved Scene',
    summary: data.summary || '',
    mimeType: data.mimeType || 'image/jpeg',
    originalFilename: data.originalFilename || 'scene.jpg',
    cleanImageUrl: `/api/storyboard/scenes/${encodeURIComponent(sceneId)}/image`,
    warning: data.warning || null,
    createdAt: data.createdAt || null,
  };
}

// List reusable saved background scenes for the signed-in allowlisted user
app.get('/api/storyboard/scenes', requireAllowedUser, async (req, res) => {
  try {
    const email = req.studioAuth.email;
    const cached = scenesListCache.get(email);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ scenes: cached.scenes });
    }
    const rows = await db.listSavedScenesByOwner(email, 30);
    const sliced = rows.map((d) => serializeSavedScene(d));
    scenesListCache.set(email, { scenes: sliced, expiresAt: Date.now() + 5 * 60 * 1000 });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ scenes: sliced });
  } catch (err) {
    console.error('List saved scenes error:', err);
    return res.status(isFirestoreQuotaError(err) ? 503 : 500).json({
      error: isFirestoreQuotaError(err)
        ? 'Daily free-tier database quota reached.'
        : 'Failed to load saved scenes.',
    });
  }
});

// Upload a background scene image, generate & cache a clean 9:16 empty background scene once, and persist it
app.post('/api/storyboard/scenes', requireAllowedUser, async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server yet.',
      });
    }

    const ownerEmail = req.studioAuth.email;
    const mimeType = String(req.body?.mimeType || 'image/jpeg').toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
      return res.status(400).json({ error: `Unsupported scene image type: ${mimeType}` });
    }
    const b64 = String(req.body?.base64 || '')
      .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
      .trim();
    if (!b64 || b64.length > 8 * 1024 * 1024) {
      return res.status(400).json({ error: 'Scene image is empty or too large (max ~5 MB).' });
    }

    const originalFilename = String(req.body?.filename || 'scene.jpg').trim().slice(0, 140) || 'scene.jpg';
    const rawName = String(req.body?.name || '').trim().slice(0, 80);

    // Step A: Inspect scene briefly to produce a clean short name & accurate surface/lighting summary
    let detectedName = rawName || originalFilename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Custom Scene';
    let sceneSummary = 'Cohesive commercial background scene matching the uploaded reference lighting and surface.';
    try {
      const descResp = await callGeminiGenerateContent(
        apiKey,
        'gemini-2.5-flash',
        {
          contents: [
            {
              parts: [
                { inlineData: { mimeType, data: b64 } },
                {
                  text: 'Inspect this background/scene image for commercial product photography. Return STRICT JSON: {"name":"Short 2-4 word scene title (e.g. Warm Wood Desk, Sunlit Marble Counter)","summary":"1 concise sentence describing the exact foreground resting surface, background elements, ambient lighting direction, and color palette (ignoring any temporary foreground clutter or central object)"}',
                },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
          },
        },
        30_000
      );
      const rawText = (descResp?.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join('')
        .trim();
      const parsed = JSON.parse(rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim());
      if (!rawName && parsed?.name) {
        detectedName = String(parsed.name).trim().slice(0, 80);
      }
      if (parsed?.summary) {
        sceneSummary = String(parsed.summary).trim().slice(0, 260);
      }
    } catch (err) {
      console.warn('Scene summary extraction failed (continuing):', err.message);
    }

    // Step B: Generate the clean, empty 9:16 background scene ONCE and cache it for reuse
    const cleanScenePrompt = `Photorealistic 9:16 vertical empty background scene photograph recreating the exact foreground surface, materials, furniture, color palette, ambient lighting direction, and cozy background aesthetic of the attached reference photo (${sceneSummary}), with a clean, completely EMPTY central foreground resting spot ready for placing a product later. STRICT REQUIREMENTS: Remove any central foreground product, distracting clutter, hands, people, logos, or text overlays. Keep the exact lighting mood, surface grain/texture, realistic depth of field (creamy f/1.4 background bokeh), level horizon, and ultra-clean commercial studio photography quality. Zero products in the foreground, zero text, zero watermarks.`;

    const imageModels = ['gemini-nano-banana-3', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image'];
    let cleanBase64 = null;
    let cleanMimeType = mimeType;
    let warning = null;

    for (const imModel of imageModels) {
      try {
        const resp = await callGeminiGenerateContent(
          apiKey,
          imModel,
          {
            contents: [
              {
                parts: [
                  { inlineData: { mimeType, data: b64 } },
                  { text: cleanScenePrompt },
                ],
              },
            ],
            generationConfig: {
              responseModalities: ['IMAGE', 'TEXT'],
              imageConfig: { aspectRatio: '9:16' },
            },
          },
          75_000
        );
        const parts = resp?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find((p) => p.inlineData && p.inlineData.data);
        if (imgPart) {
          cleanMimeType = imgPart.inlineData.mimeType || 'image/jpeg';
          cleanBase64 = imgPart.inlineData.data;
          break;
        }
      } catch (err) {
        console.warn(`Clean scene generation failed on ${imModel}:`, err.message);
        warning = err.message || 'Clean scene generation failed.';
      }
    }

    if (!cleanBase64) {
      // Graceful fallback: store uploaded image so user is never blocked
      cleanBase64 = b64;
      cleanMimeType = mimeType;
      warning = `Saved your uploaded scene directly (clean 9:16 regeneration unavailable: ${warning || 'model error'}).`;
    } else {
      warning = null;
    }

    const sceneId = `sc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const cleanChunks = await saveStoryboardAsset(`scenes/${sceneId}`, 'clean', cleanMimeType, cleanBase64);

    const docData = {
      sceneId,
      ownerEmail,
      name: detectedName,
      summary: sceneSummary,
      originalFilename,
      mimeType: cleanMimeType,
      cleanChunks,
      warning,
      createdAt,
    };
    await db.upsertSavedScene(sceneId, ownerEmail, docData);
    invalidateUserScenesCache(ownerEmail);
    const sceneBuf = Buffer.from(cleanBase64, 'base64');
    const sceneExt = cleanMimeType === 'image/png' ? 'png' : cleanMimeType === 'image/webp' ? 'webp' : 'jpg';
    const sceneBase = String(detectedName || 'scene')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'scene';
    setCachedImage(`scene:${sceneId}`, {
      ownerEmail,
      mimeType: cleanMimeType,
      buffer: sceneBuf,
      downloadName: `${sceneBase}_clean_scene_9x16.${sceneExt}`,
    });

    return res.json(serializeSavedScene(docData));
  } catch (err) {
    console.error('Create saved scene error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Failed to save scene.' });
  }
});

// Serve a cached Clean 9:16 Scene image from Cloudflare R2
app.get('/api/storyboard/scenes/:sceneId/image', requireAllowedUser, async (req, res) => {
  try {
    const sceneId = String(req.params.sceneId || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(sceneId)) {
      return res.status(400).json({ error: 'Invalid scene ID.' });
    }
    const cacheKey = `scene:${sceneId}`;
    const cached = getCachedImage(cacheKey);
    if (cached) {
      if (cached.ownerEmail !== req.studioAuth.email) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      res.setHeader('Content-Type', cached.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
      if (req.query.download === '1' || req.query.download === 'true') {
        res.setHeader('Content-Disposition', `attachment; filename="${cached.downloadName}"`);
      }
      return res.send(cached.buffer);
    }

    const data = await db.getSavedScene(sceneId);
    if (!data) {
      return res.status(404).json({ error: 'Saved scene not found.' });
    }
    if (data.ownerEmail !== req.studioAuth.email) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const asset = await loadStoryboardAsset(`scenes/${sceneId}`, 'clean');
    if (!asset) {
      return res.status(404).json({ error: 'Scene image data not found.' });
    }
    const ext = asset.mimeType === 'image/png' ? 'png' : asset.mimeType === 'image/webp' ? 'webp' : 'jpg';
    const safeBase = String(data.name || 'scene')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'scene';
    const downloadName = `${safeBase}_clean_scene_9x16.${ext}`;
    setCachedImage(cacheKey, {
      ownerEmail: data.ownerEmail,
      mimeType: asset.mimeType,
      buffer: asset.buffer,
      downloadName,
    });
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    }
    return res.send(asset.buffer);
  } catch (err) {
    console.error('Load saved scene image error:', err);
    return res.status(500).json({ error: 'Could not load scene image.' });
  }
});

// Delete a reusable saved scene & its Cloudflare R2 image
app.delete('/api/storyboard/scenes/:sceneId', requireAllowedUser, async (req, res) => {
  try {
    const sceneId = String(req.params.sceneId || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(sceneId)) {
      return res.status(400).json({ error: 'Invalid scene ID.' });
    }
    const data = await withTimeout(
      db.getSavedScene(sceneId),
      15_000,
      'Delete timed out while checking saved scene.'
    );
    if (!data) {
      return res.status(404).json({ error: 'Saved scene not found.' });
    }
    if (data.ownerEmail !== req.studioAuth.email) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    await withTimeout(
      (async () => {
        await deleteAssetsSubcollection(`scenes/${sceneId}`);
        await db.deleteSavedScene(sceneId);
      })(),
      15_000,
      'Delete timed out while removing saved scene.'
    );
    evictCachedImagesByPrefix(`scene:${sceneId}`);
    invalidateUserScenesCache(req.studioAuth.email);
    return res.json({ ok: true, deletedId: sceneId });
  } catch (err) {
    console.error('Delete saved scene error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Failed to delete saved scene.' });
  }
});

// List saved & in-progress storyboard jobs for the signed-in allowlisted user
app.get('/api/storyboard/jobs', requireAllowedUser, async (req, res) => {
  try {
    const email = req.studioAuth.email;
    const productSlug = String(req.query.productSlug || '').trim();
    const cached = jobsListCache.get(email);
    let allJobs = null;
    if (cached && cached.expiresAt > Date.now()) {
      allJobs = cached.jobs;
    } else {
      const rows = await db.listStoryboardJobsByOwner(email, '', 30);
      allJobs = rows.map((d) => serializeStoryboardJob(d));
      const hasGenerating = allJobs.some((j) => j.status === 'generating');
      jobsListCache.set(email, {
        jobs: allJobs,
        expiresAt: Date.now() + (hasGenerating ? 1500 : 30_000),
      });
    }
    const filtered = productSlug ? allJobs.filter((j) => j.productSlug === productSlug) : allJobs;
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ jobs: filtered.slice(0, 20) });
  } catch (err) {
    console.error('List storyboard jobs error:', err);
    return res.status(500).json({ error: 'Failed to load saved storyboards.' });
  }
});

// Serve saved clean hero, clean scene, storyboard, or retained reference image (ref_0..ref_2) with optional ?download=1 header
app.get('/api/storyboard/jobs/:jobId/image/:kind', requireAllowedUser, async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const kind = String(req.params.kind || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(jobId) || !/^(hero|scene|storyboard|ref_[0-2])$/.test(kind)) {
      return res.status(400).json({ error: 'Invalid storyboard image path.' });
    }
    const versionParam = String(req.query.v || '').trim();
    const cacheKey = `job:${jobId}:${kind}`;
    const cached = getCachedImage(cacheKey);
    if (cached) {
      if (cached.ownerEmail !== req.studioAuth.email) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      res.setHeader('Content-Type', cached.mimeType);
      res.setHeader(
        'Cache-Control',
        versionParam ? 'private, max-age=31536000, immutable' : 'private, max-age=3600'
      );
      if (req.query.download === '1' || req.query.download === 'true') {
        res.setHeader('Content-Disposition', `attachment; filename="${cached.downloadName}"`);
      }
      return res.send(cached.buffer);
    }

    const data = await db.getStoryboardJob(jobId);
    if (!data) {
      return res.status(404).json({ error: 'Storyboard job not found.' });
    }
    if (data.ownerEmail !== req.studioAuth.email) {
      return res.status(403).json({ error: 'Access denied.' });
    }

    let refFilename = null;
    if (kind.startsWith('ref_')) {
      const refIdx = Number(kind.slice(4));
      const refMeta = (Array.isArray(data.references) ? data.references : []).find(
        (r, i) => (typeof r.index === 'number' ? r.index : i) === refIdx
      );
      if (!refMeta) {
        return res.status(404).json({ error: 'Reference image not found for this project.' });
      }
      refFilename = refMeta.filename || null;
    } else if (kind === 'scene') {
      if (!data.hasCleanScene) {
        return res.status(404).json({ error: 'Background scene image not available for this project.' });
      }
    } else {
      const hasAsset = kind === 'hero' ? data.hasCleanHero : data.hasStoryboard;
      if (!hasAsset) {
        return res.status(404).json({ error: 'Image not available for this storyboard.' });
      }
    }

    const asset = await loadStoryboardAsset(`jobs/${jobId}`, kind);
    if (!asset) {
      return res.status(404).json({ error: 'Image data not found.' });
    }
    const ext = asset.mimeType === 'image/png' ? 'png' : asset.mimeType === 'image/webp' ? 'webp' : 'jpg';
    const baseLabel =
      data.productSlug && data.productSlug !== 'custom'
        ? data.productSlug
        : data.productName || data.productTitle || 'product';
    const safeBase = String(baseLabel)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'product';
    let downloadName;
    if (kind.startsWith('ref_')) {
      const cleanRefName = String(refFilename || `${safeBase}_${kind}.${ext}`)
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '');
      downloadName = cleanRefName || `${safeBase}_${kind}.${ext}`;
    } else if (kind === 'hero') {
      downloadName = `${safeBase}_clean_hero_9x16.${ext}`;
    } else if (kind === 'scene') {
      downloadName = `${safeBase}_clean_scene_9x16.${ext}`;
    } else {
      downloadName = `${safeBase}_storyboard_${data.sceneCount || 3}scenes_${data.durationSec || 8}s.${ext}`;
    }

    setCachedImage(cacheKey, {
      ownerEmail: data.ownerEmail,
      mimeType: asset.mimeType,
      buffer: asset.buffer,
      downloadName,
    });

    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader(
      'Cache-Control',
      versionParam ? 'private, max-age=31536000, immutable' : 'private, max-age=3600'
    );
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    }
    return res.send(asset.buffer);
  } catch (err) {
    console.error('Load storyboard image error:', err);
    return res.status(500).json({ error: 'Could not load storyboard image.' });
  }
});

// Delete a saved storyboard project AND all associated Cloudflare R2 image assets
app.delete('/api/storyboard/jobs/:jobId', requireAllowedUser, async (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(jobId)) {
      return res.status(400).json({ error: 'Invalid job ID.' });
    }
    const data = await withTimeout(
      db.getStoryboardJob(jobId),
      15_000,
      'Delete timed out while checking project.'
    );
    if (!data) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    if (data.ownerEmail !== req.studioAuth.email) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const deletedAssetDocs = await withTimeout(
      (async () => {
        const count = await deleteAssetsSubcollection(`jobs/${jobId}`);
        await db.deleteStoryboardJob(jobId);
        return count;
      })(),
      15_000,
      'Delete timed out while removing project.'
    );
    evictCachedImagesByPrefix(`job:${jobId}:`);
    invalidateUserJobsCache(req.studioAuth.email);
    return res.json({
      ok: true,
      deletedId: jobId,
      deletedAssetDocs,
    });
  } catch (err) {
    console.error('Delete storyboard job error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Failed to delete project.' });
  }
});

app.post('/api/storyboard/generate', requireAllowedUser, async (req, res) => {
  let activeJobId = null;
  try {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server yet.',
      });
    }

    const ownerEmail = req.studioAuth.email;
    const productSlug = String(req.body?.productSlug || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 100);
    const rawProductName = String(req.body?.productName || '').trim().slice(0, 120);
    const productName = rawProductName || 'Custom Product';
    const isCustomProduct = !productSlug || productSlug === 'custom';
    const sceneCount = Number(req.body?.sceneCount ?? 3);
    const durationSec = Number(req.body?.durationSec ?? 8);
    const settingKey = String(req.body?.setting || 'cozy_desk');
    const requestedSceneId = String(req.body?.sceneId || '').trim();
    const requestedJobId = String(req.body?.jobId || '').trim();
    const customNotes = String(req.body?.notes || '').trim().slice(0, 400);
    const generateCleanHero = true;

    if (!ALLOWED_SCENE_COUNTS.has(sceneCount)) {
      return res.status(400).json({ error: 'Scene count must be one of 1, 2, 3, 4, or 6.' });
    }
    if (!ALLOWED_DURATIONS.has(durationSec)) {
      return res.status(400).json({ error: 'Duration must be one of 4s, 6s, 8s, 10s, or 15s.' });
    }

    // Load all reference images into memory FIRST (including saved_ref from the same jobId being overridden)
    const refs = await loadReferenceImages(req.body?.references, ownerEmail);

    // Optional reusable Clean 9:16 Background Scene from saved_scenes
    let loadedScene = null;
    if (requestedSceneId) {
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(requestedSceneId)) {
        return res.status(400).json({ error: 'Invalid scene ID.' });
      }
      const sceneData = await db.getSavedScene(requestedSceneId);
      if (!sceneData) {
        return res.status(404).json({ error: 'Selected background scene was not found.' });
      }
      if (sceneData.ownerEmail !== ownerEmail) {
        return res.status(403).json({ error: 'Access denied to selected scene.' });
      }
      const sceneAsset = await loadStoryboardAsset(`scenes/${requestedSceneId}`, 'clean');
      if (!sceneAsset) {
        return res.status(404).json({ error: 'Selected scene image data is missing.' });
      }
      loadedScene = {
        sceneId: requestedSceneId,
        name: sceneData.name || 'Saved Scene',
        summary: sceneData.summary || '',
        mimeType: sceneAsset.mimeType || sceneData.mimeType || 'image/jpeg',
        base64: sceneAsset.buffer.toString('base64'),
      };
    }

    const windows = buildEvenSceneWindows(sceneCount, durationSec);
    const settingInstruction = loadedScene
      ? `STRICTLY match the attached Clean Background Scene image ("${loadedScene.name}"${loadedScene.summary ? `: ${loadedScene.summary}` : ''}) 1:1 — exact resting surface, furniture/backdrop elements, ambient lighting direction, color temperature, and creamy shallow depth of field.`
      : SETTING_PRESETS[settingKey] || SETTING_PRESETS.match_thumbnail;

    // Override existing project in-place when jobId is supplied and owned by this user; otherwise create new
    const nowIso = new Date().toISOString();
    let jobId = `sb_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    let createdAt = nowIso;
    let isOverridingExisting = false;

    if (requestedJobId && /^[A-Za-z0-9_-]{6,64}$/.test(requestedJobId)) {
      const existingData = await db.getStoryboardJob(requestedJobId);
      if (existingData) {
        if (existingData.ownerEmail !== ownerEmail) {
          return res.status(403).json({ error: 'Access denied to update this project.' });
        }
        jobId = requestedJobId;
        createdAt = existingData.createdAt || nowIso;
        isOverridingExisting = true;
      }
    }

    activeJobId = jobId;
    const jobR2Prefix = `jobs/${jobId}`;

    // Clear stale R2 objects when overriding an existing project so zero orphaned files remain
    if (isOverridingExisting) {
      await deleteAssetsSubcollection(jobR2Prefix);
    }

    const savedReferencesMeta = [];
    for (let i = 0; i < refs.length; i += 1) {
      const r = refs[i];
      const chunks = await saveStoryboardAsset(jobR2Prefix, `ref_${i}`, r.mimeType, r.base64);
      savedReferencesMeta.push({
        index: i,
        kind: r.kind === 'thumbnail' ? 'thumbnail' : 'upload',
        slug: r.slug || null,
        filename: r.filename,
        mimeType: r.mimeType,
        chunks,
      });
    }

    let cleanSceneChunks = 0;
    let cleanScenePart = null;
    if (loadedScene) {
      cleanSceneChunks = await saveStoryboardAsset(jobR2Prefix, 'scene', loadedScene.mimeType, loadedScene.base64);
      cleanScenePart = {
        inlineData: { mimeType: loadedScene.mimeType, data: loadedScene.base64 },
      };
    }

    await db.upsertStoryboardJob(jobId, {
      jobId,
      ownerEmail,
      productSlug: productSlug || 'custom',
      productName,
      productTitle: productName.toUpperCase(),
      sceneCount,
      durationSec,
      setting: settingKey,
      sceneId: loadedScene ? loadedScene.sceneId : null,
      sceneName: loadedScene ? loadedScene.name : null,
      generateCleanHero,
      notes: customNotes,
      references: savedReferencesMeta,
      status: 'generating',
      step: 'planning',
      stepMessage: `Step 1/${generateCleanHero ? 3 : 2}: Planning ${sceneCount} scenes & Flow prompt...`,
      hasCleanHero: false,
      cleanHeroChunks: 0,
      hasCleanScene: Boolean(loadedScene),
      cleanSceneMimeType: loadedScene ? loadedScene.mimeType : 'image/jpeg',
      cleanSceneChunks,
      hasStoryboard: false,
      storyboardChunks: 0,
      scenes: [],
      flowPrompt: '',
      storyboardPrompt: '',
      warning: null,
      error: null,
      createdAt,
      updatedAt: nowIso,
    });
    if (isOverridingExisting) evictCachedImagesByPrefix(`job:${jobId}:`);
    invalidateUserJobsCache(ownerEmail);

    const refImageParts = refs.map((r) => ({
      inlineData: { mimeType: r.mimeType, data: r.base64 },
    }));

    // Step 1: Vision-grounded Scene Planner + Google Flow Gimbal Prompt
    const plannerProductContext = rawProductName
      ? `for "${rawProductName}"`
      : 'and identify the exact product shown';
    const plannerAttachmentLead = cleanScenePart
      ? `Inspect the first ${refs.length} attached product reference image(s) ${plannerProductContext} AND the FINAL attached image, which is the exact Clean 9:16 Background Scene ("${loadedScene.name}") where the product MUST be placed.`
      : `Inspect the attached ${refs.length} product reference image(s) ${plannerProductContext} carefully.`;
    const plannerInstruction = `You are an elite commercial product video director creating a Product Storyboard and Google Flow (Ingredients to Video) animation prompt.
${plannerAttachmentLead}

STRICT RULES (NEVER VIOLATE):
1. EXACT SCENE COUNT: Design EXACTLY ${sceneCount} distinct, visually non-repetitive scenes fitting a ${durationSec}-second 9:16 vertical commercial video with these exact timestamps:
${windows.map((w) => `   - Scene ${w.number}: ${w.labelRange} (Flow timestamp [${w.flowRange}])`).join('\n')}
2. HANDS-FREE HERO THUMBNAIL vs. WORN/IN-USE STORYBOARD SCENES:
   - The standalone "cleanHeroPrompt" (final 9:16 hero thumbnail) MUST ALWAYS be 100% hands-free and people-free: completely remove all hands, arms, skin, clothing, and people, placing the exact product standing or resting cleanly on the foreground surface${cleanScenePart ? ' of the attached Clean Background Scene' : ' by itself'} (if it is a soft bag, stand it upright neatly structured on the surface with its strap draped naturally beside it).
   - For the storyboard "scenes" and Flow prompt: inspect whether the attached product reference image(s) show the product being WORN or ACTIVELY USED (e.g., worn crossbody/shoulder, worn on a person, held/opened/poured/demonstrated by hands).
     * IF the product reference image(s) show the product being worn or used: DO consider including 1–2 natural worn or in-use lifestyle scene(s) in the storyboard (for example: combining clean product-on-surface hero/detail shots with a worn or in-use shot that showcases real-world scale, fit, or function). Keep any worn/in-use scene tasteful and Flow-safe with faceless / neck-down framing (no identifiable human faces) and clean neutral styling.
     * IF the product reference image(s) are strictly product-only (no wearing/using shown): keep ALL storyboard scenes clean, hands-free product-only shots on the surface — do not invent people or hands.
3. ZERO INVENTION — STRICT VISIBLE-STATE FIDELITY (CRITICAL FOR GOOGLE FLOW):
   - NEVER invent unseen product states, disassembled views, hidden interiors, pouring/spraying actions, liquids, ice, food, accessories, or secondary props that are NOT visibly present in the attached product reference image(s) AND NOT explicitly requested in USER DIRECTION below.
   - For example: if the product reference image(s) only show a closed container/lid/zipper/case, keep it CLOSED in every scene — do NOT invent an open-lid water pour, unzipped interior, unscrewed cap, or detached parts. Build all scene variety purely through camera framing, angles, macro texture/hardware close-ups, lighting depth, and (only if shown in the reference images) worn/held lifestyle views!
   - ONLY include an opened, disassembled, pouring, or prop-interaction scene if an attached reference image actually shows that exact state OR if USER DIRECTION explicitly asks for it. When an open/detached state IS explicitly shown or requested, lock the exact exposed edge/material verbatim (with ZERO invented clear plastic rims, extra rings, or fake caps) and keep any required secondary prop plain and completely unbranded.
4. 1:1 PRODUCT FIDELITY & STRICT LOGO / BLANK-SURFACE LOCK (ANY PRODUCT):
   - Describe the EXACT real product visible in the product reference image(s) — exact colors, material texture, stitching, seams, hardware, clasps, straps, lids, lenses, or buttons. NEVER invent fake accessories or features not visible in the references.
   - Inspect branding carefully and write a strict "logoPlacementLock":
     * If the product has a visible brand logo/mark: specify the EXACT count (usually ONLY ONE), exact spelling/casing, and exact location on the product, AND explicitly state that ALL other surfaces of the product remain 100% smooth, plain, and blank with ZERO duplicate, embossed, debossed, stamped, or secondary logos anywhere else.
     * If the product has NO visible brand logo: explicitly state that the product is 100% unbranded and every surface stays completely plain and blank with ZERO invented logos, brand names, or text.
5. HARDWARE LOCK & SINGLE INSTANCE (AVOID AI MORPHS):
   - Write a strict "hardwareStructureLock" describing the product's exact structural parts/hardware (handles, straps, zippers, hinges, lids, clasps) AND explicitly forbidding common AI morphs or invented attachments (never invent extra handles, straps, pockets, buttons, clear plastic rims, or duplicate parts).
   - NEVER put two conflicting movable states side-by-side if it risks AI rendering duplicate parts at once.
   - SINGLE PRODUCT ONLY: ONLY ONE instance of the product may appear in any scene — NEVER clone or duplicate the product.
6. ZERO CAMERA SHAKE (3-AXIS GIMBAL ONLY): NEVER use the word "handheld" or complex 360 orbits. Every camera move must specify calm, slow, constant-speed 3-axis motorized gimbal motion on ONE clean axis per scene (slow steady forward gimbal push-in, silky-smooth horizontal gimbal glide, ultra-slow steady upward gimbal tilt, or calm slow gimbal pull-back), locked level horizon, zero jitter, zero zooming in-and-out pumping.
7. CLEAN HARD CUTS ONLY: Transitions between scenes MUST be "Clean hard cut" (and "Hold final frame" on the final scene). NEVER use whip pans, flash transitions, or mirror effects.
8. SETTING & LIGHTING: ${settingInstruction} (Keep background clean and minimal — no cartoon figurines or distracting clutter.)
9. BREATHING ROOM: Every scene frames the product cleanly with comfortable space on left and right edges (never suffocating or cropped off-frame, except deliberate macro detail shots).
${customNotes ? `10. USER DIRECTION (explicitly requested by user): ${customNotes}` : ''}

Return STRICT JSON matching this exact schema:
{
  "productTitle": "SHORT UPPERCASE PRODUCT TITLE (2-5 words)",
  "productIdentity": "Concise 1-sentence exact visual spec of the product from the reference image(s), including exact color, finish, hardware, stitching, and exact logo spelling if visible",
  "logoPlacementLock": "1 strict sentence stating exact logo count, spelling, and location (or that it is 100% unbranded) AND explicitly locking all other product surfaces as 100% smooth/plain/blank with ZERO duplicate, embossed, secondary, or invented logos anywhere else",
  "hardwareStructureLock": "1 strict sentence locking the exact hardware/silhouette/attachments from the reference image(s) and explicitly forbidding invented or morphed extra parts",
  "hasInUseReference": true,
  "settingSummary": "Concise 1-sentence cohesive environment & lighting description matching the scenes",
  "cleanHeroPrompt": "Detailed photorealistic 9:16 vertical 100% HANDS-FREE, PEOPLE-FREE product-only hero photograph description placing the EXACT product upright/resting on the surface in the cohesive setting with generous breathing room left & right, zero hands, zero people, realistic soft contact shadow, creamy f/1.4 bokeh",
  "scenes": [
    {
      "number": "01",
      "timestamp": "0:00 - 0:02.7",
      "flowRange": "00:00-00:02.7",
      "title": "SHORT UPPERCASE SCENE TITLE (2-4 words)",
      "includesHumanUse": false,
      "visualDescription": "Detailed photorealistic still-frame description for the storyboard artist showing exact framing, product placement (or faceless neck-down worn/in-use styling ONLY when shown in references or requested), ZERO invented props or unseen states, lighting, shadows, and strict 1:1 product details",
      "shot": "e.g. Medium wide / Tight macro / Lifestyle worn 3/4 view",
      "angle": "e.g. Eye-level / 45-deg close-up / Slightly elevated POV",
      "action": "Short 3-axis gimbal motion note (5-10 words)",
      "transition": "Clean hard cut (or Hold final frame for last scene)",
      "flowScenePrompt": "1-2 sentences describing the exact calm 3-axis gimbal movement and what stays sharp/unchanged during this shot"
    }
  ]
}`;

    const plannerParts = cleanScenePart
      ? [...refImageParts, cleanScenePart, { text: plannerInstruction }]
      : [...refImageParts, { text: plannerInstruction }];

    const plannerModels = ['gemini-2.5-flash', 'gemini-3.5-flash'];
    let plan = null;
    let plannerErr = null;
    for (const pm of plannerModels) {
      try {
        const planResp = await callGeminiGenerateContent(
          apiKey,
          pm,
          {
            contents: [{ parts: plannerParts }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.4,
            },
          },
          45_000
        );
        const rawText = (planResp?.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || '')
          .join('')
          .trim();
        const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
        plan = JSON.parse(cleaned);
        if (plan && Array.isArray(plan.scenes) && plan.scenes.length > 0) {
          break;
        }
      } catch (err) {
        plannerErr = err;
      }
    }

    if (!plan || !Array.isArray(plan.scenes) || plan.scenes.length === 0) {
      throw plannerErr || new Error('Gemini planner did not return a valid storyboard plan.');
    }

    const normalizedScenes = windows.map((w, idx) => {
      const src = plan.scenes[idx] || plan.scenes[plan.scenes.length - 1] || {};
      const isLast = idx === windows.length - 1;
      return {
        number: w.number,
        timestamp: w.labelRange,
        flowRange: w.flowRange,
        title: String(src.title || `SCENE ${w.number}`).toUpperCase().slice(0, 40),
        includesHumanUse: Boolean(src.includesHumanUse),
        visualDescription: String(src.visualDescription || `Clean photorealistic commercial view of ${productName}.`),
        shot: String(src.shot || (idx === 0 ? 'Medium wide' : 'Close-up detail')),
        angle: String(src.angle || 'Eye-level'),
        action: String(src.action || 'Slow steady 3-axis gimbal glide').replace(/handheld/gi, '3-axis gimbal'),
        transition: isLast ? 'Hold final frame' : 'Clean hard cut',
        flowScenePrompt: String(src.flowScenePrompt || src.action || 'Calm, slow steady 3-axis gimbal movement keeping the product completely sharp and unchanged.').replace(/handheld/gi, '3-axis gimbal'),
      };
    });

    const hasInUseStoryboardScene =
      Boolean(plan.hasInUseReference) || normalizedScenes.some((s) => s.includesHumanUse);

    const productTitle = String(plan.productTitle || productName).toUpperCase().slice(0, 48);
    const resolvedProductName =
      isCustomProduct && !rawProductName && plan.productTitle
        ? String(plan.productTitle)
            .trim()
            .toLowerCase()
            .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
            .slice(0, 120)
        : productName;
    const productIdentity = String(plan.productIdentity || resolvedProductName).trim();
    const logoPlacementLock = String(
      plan.logoPlacementLock ||
        'Render ONLY the exact logo(s) in their exact count and position shown in the hero reference; keep all remaining product surfaces 100% smooth, plain, and blank with ZERO duplicate, embossed, debossed, secondary, or invented logos anywhere else.'
    ).trim();
    const hardwareStructureLock = String(
      plan.hardwareStructureLock ||
        'Preserve the exact product silhouette, attachments, and hardware 1:1 from the hero reference with ZERO morphed, duplicated, or invented parts.'
    ).trim();
    const settingSummary = String(plan.settingSummary || loadedScene?.summary || settingInstruction).trim();

    const sequenceChain = normalizedScenes.map((s) => s.number).join(' -> ');
    const flowLines = normalizedScenes.map((s, idx) => {
      const prefix = idx === 0 ? `Scene ${s.number}:` : `CLEAN HARD CUT to Scene ${s.number}:`;
      return `- [${s.flowRange}] ${prefix} ${s.flowScenePrompt}`;
    });
    const flowEnvironmentClause = cleanScenePart
      ? `Keep the exact product from the attached Product Hero Thumbnail (${productIdentity}) and the exact background environment, surface, and lighting from the attached Clean Background Scene (${settingSummary}) 100% consistent across every shot.`
      : `Keep the exact product (${productIdentity}) and cohesive visual aesthetic (${settingSummary}) 100% consistent across every shot.`;
    const flowPrompt = [
      `Produce a continuous full-screen 9:16 commercial product video containing ONLY the exact ${sceneCount} scene${sceneCount === 1 ? '' : 's'} shown in the attached Product Storyboard in strict chronological order (${sequenceChain}). Render every shot edge-to-edge full-screen with no storyboard borders, no grid lines, no on-screen text, no extra scenes, and no whip or mirror transitions. Filmed on a heavy professional 3-axis motorized gimbal with calm, slow, constant-speed motion, locked level horizon, zero camera shake, and zero zoom pumping. ${flowEnvironmentClause}`,
      `Strict branding, hardware & state lock: ONLY ONE instance of the product exists in any shot — never clone or duplicate the product, never invent extra caps, rims, liquids, props, or unshown product states, and keep any explicitly shown secondary prop plain and completely unbranded. ${logoPlacementLock} ${hardwareStructureLock}`,
      ...flowLines,
    ].join('\n');

    const imageModels = ['gemini-nano-banana-3', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image'];

    // Step 2 (Optional, Default ON): Generate Clean Hands-Free 9:16 Hero Thumbnail placed into the Scene
    let cleanHeroBase64 = null;
    let cleanHeroMimeType = 'image/jpeg';
    let cleanHeroPart = null;
    let cleanHeroChunks = 0;
    let heroWarning = null;

    if (generateCleanHero) {
      await db.patchStoryboardJob(jobId, {
        step: 'generating_hero',
        stepMessage: cleanScenePart
          ? 'Step 2/3: Placing clean 9:16 product thumbnail into your scene...'
          : 'Step 2/3: Creating 100% hands-free 9:16 desk thumbnail...',
        productName: resolvedProductName,
        productTitle,
        scenes: normalizedScenes,
        flowPrompt,
        updatedAt: new Date().toISOString(),
      });

      const cleanHeroPrompt = cleanScenePart
        ? `Photorealistic 9:16 vertical product hero photograph placing the EXACT product from the first ${refs.length} product reference image(s) (${productIdentity}) standing/resting neatly upright and centered on the empty foreground surface of the FINAL attached Clean Background Scene image (${settingSummary}). ${String(plan.cleanHeroPrompt || '')} STRICT REQUIREMENTS: Match the FINAL attached Clean Background Scene 1:1 (exact desk/table surface, background items, ambient lighting direction, color temperature, and shallow depth of field). Completely remove any hands, fingers, arms, tattoos, clothing, or people seen in the product references — this MUST be a 100% hands-free, people-free studio product photograph. Preserve the exact product 1:1 with zero invented parts. ${logoPlacementLock} ${hardwareStructureLock} Realistic soft grounded contact shadow matching the scene's lighting, comfortable breathing space on both left and right sides, no text overlays, no watermarks.`
        : `Photorealistic 9:16 vertical product hero photograph of the EXACT product from the attached reference image(s) (${productIdentity}) standing/resting neatly upright and centered on the surface in this cohesive setting: ${settingSummary}. ${String(plan.cleanHeroPrompt || '')} STRICT REQUIREMENTS: Completely remove any hands, fingers, arms, tattoos, clothing, or people seen in the reference images — this MUST be a 100% hands-free, people-free studio product photograph. Preserve the exact product 1:1 with zero invented parts. ${logoPlacementLock} ${hardwareStructureLock} Comfortable breathing space on both left and right sides so it does not crowd the frame, realistic soft grounded contact shadow on the surface, creamy f/1.4 shallow depth of field, clean clutter-free background, no text overlays, no watermarks.`;

      const heroInputParts = cleanScenePart
        ? [...refImageParts, cleanScenePart, { text: cleanHeroPrompt }]
        : [...refImageParts, { text: cleanHeroPrompt }];

      for (const imModel of imageModels) {
        try {
          const heroResp = await callGeminiGenerateContent(
            apiKey,
            imModel,
            {
              contents: [{ parts: heroInputParts }],
              generationConfig: {
                responseModalities: ['IMAGE', 'TEXT'],
                imageConfig: { aspectRatio: '9:16' },
              },
            },
            75_000
          );
          const parts = heroResp?.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find((p) => p.inlineData && p.inlineData.data);
          if (imgPart) {
            cleanHeroMimeType = imgPart.inlineData.mimeType || 'image/jpeg';
            cleanHeroBase64 = imgPart.inlineData.data;
            cleanHeroPart = {
              inlineData: { mimeType: cleanHeroMimeType, data: cleanHeroBase64 },
            };
            break;
          }
        } catch (err) {
          console.warn(`Clean hero generation failed on ${imModel}:`, err.message);
          heroWarning = err.message || 'Clean hero generation failed.';
        }
      }
      if (cleanHeroBase64) {
        cleanHeroChunks = await saveStoryboardAsset(jobR2Prefix, 'hero', cleanHeroMimeType, cleanHeroBase64);
      }
    }

    // Step 3: Generate the Product Storyboard Sheet anchored to Clean Hero + Clean Background Scene + Product Refs
    await db.patchStoryboardJob(jobId, {
      step: 'generating_storyboard',
      stepMessage: `Step ${generateCleanHero ? '3/3' : '2/2'}: Rendering ${sceneCount}-scene Product Storyboard...`,
      productName: resolvedProductName,
      productTitle,
      scenes: normalizedScenes,
      flowPrompt,
      hasCleanHero: Boolean(cleanHeroBase64),
      cleanHeroMimeType,
      cleanHeroChunks,
      updatedAt: new Date().toISOString(),
    });

    const panelSpecs = normalizedScenes
      .map(
        (s) =>
          `Panel ${s.number} (${s.number} | ${s.timestamp} | ${s.title}): ${s.visualDescription} Notes: SHOT: ${s.shot} | ANGLE: ${s.angle} | ACTION: ${s.action} | TRANSITION: ${s.transition}.`
      )
      .join('\n');

    const humanRuleForBoard = hasInUseStoryboardScene
      ? 'For product-only panels, keep the frame strictly hands-free resting on the surface; for worn or in-use panels specified below, render natural faceless (neck-down) lifestyle wearing/use matching the reference scale and fit with zero identifiable faces'
      : 'with ZERO hands, ZERO people, ZERO arms, and ZERO hallucinated parts, placed cleanly on the surface';

    const closingBoardStyle = hasInUseStoryboardScene
      ? 'photorealistic commercial product & faceless lifestyle photography inside every panel'
      : '100% hands-free photorealistic product photography inside every panel';

    const anchorNote = [
      cleanHeroPart ? 'matching the attached clean hands-free product hero image 1:1 for product accuracy' : '',
      cleanScenePart ? 'and strictly matching the attached Clean Background Scene image 1:1 for surface, backdrop, and lighting' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const storyboardAspectRatio = getStoryboardAspectRatio(sceneCount);
    const storyboardPrompt = `A sleek, ultra-clean VERTICAL PORTRAIT (${storyboardAspectRatio}) commercial production sheet titled at the top in crisp refined typography: 'PRODUCT STORYBOARD' with subtitle '${productTitle}' on the left and '${sceneCount} ${sceneCount === 1 ? 'SCENE' : 'SCENES'} | 9:16 PORTRAIT | ${durationSec} SECONDS' on the right, on a clean dark charcoal-black matte background. Arrange ${describeGridLayout(sceneCount)}. STRICT ORIENTATION LOCK: BOTH the overall sheet AND every individual scene photo panel MUST be strictly VERTICAL 9:16 PORTRAIT (taller than wide) — NEVER draw horizontal, widescreen, or landscape photo panels. Every panel features ONLY ONE instance of the EXACT product from the attached reference image(s) (${productIdentity}) with strict 1:1 fidelity (${humanRuleForBoard}) in the exact cohesive environment (${settingSummary})${anchorNote ? `, ${anchorNote}` : ''}. ${logoPlacementLock} ${hardwareStructureLock} Any secondary prop or pouring source must be plain and completely unbranded:
${panelSpecs}
Ultra-clean vertical portrait commercial agency storyboard layout, ONLY ${sceneCount} tall vertical 9:16 portrait panel${sceneCount === 1 ? '' : 's'} total, ${closingBoardStyle}, comfortable breathing room around the product, legible clean minimalist English typography, zero typos, zero landscape frames, zero extra panels, zero watermarks.`;

    const storyboardRefParts = [
      ...(cleanHeroPart ? [cleanHeroPart] : []),
      ...(cleanScenePart ? [cleanScenePart] : []),
      ...refImageParts,
    ];

    let storyboardBase64 = null;
    let storyboardMimeType = 'image/jpeg';
    let storyboardModel = null;
    let storyboardChunks = 0;
    let imageWarning = null;

    for (const imModel of imageModels) {
      try {
        const imgResp = await callGeminiGenerateContent(
          apiKey,
          imModel,
          {
            contents: [{ parts: [...storyboardRefParts, { text: storyboardPrompt }] }],
            generationConfig: {
              responseModalities: ['IMAGE', 'TEXT'],
              imageConfig: { aspectRatio: storyboardAspectRatio },
            },
          },
          90_000
        );
        const parts = imgResp?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find((p) => p.inlineData && p.inlineData.data);
        if (imgPart) {
          storyboardMimeType = imgPart.inlineData.mimeType || 'image/jpeg';
          storyboardBase64 = imgPart.inlineData.data;
          storyboardModel = imModel;
          break;
        }
      } catch (err) {
        console.warn(`Storyboard image generation failed on ${imModel}:`, err.message);
        imageWarning = err.message || 'Image generation failed.';
      }
    }

    if (storyboardBase64) {
      storyboardChunks = await saveStoryboardAsset(jobR2Prefix, 'storyboard', storyboardMimeType, storyboardBase64);
    }

    const warnings = [];
    if (generateCleanHero && !cleanHeroBase64) {
      warnings.push(`Clean hands-free hero could not be generated (${heroWarning || 'model error'}).`);
    }
    if (!storyboardBase64) {
      warnings.push(
        `Could not generate storyboard image directly (${imageWarning || 'quota/model error'}). You can still copy the Storyboard Prompt and Flow Prompt below.`
      );
    }

    const finishedAt = new Date().toISOString();
    const finalDoc = {
      jobId,
      ownerEmail,
      productSlug: productSlug || 'custom',
      productName: resolvedProductName,
      productTitle,
      sceneCount,
      durationSec,
      setting: settingKey,
      sceneId: loadedScene ? loadedScene.sceneId : null,
      sceneName: loadedScene ? loadedScene.name : null,
      generateCleanHero,
      notes: customNotes,
      references: savedReferencesMeta,
      productIdentity,
      logoPlacementLock,
      hardwareStructureLock,
      settingSummary,
      cleanHeroPromptText: String(plan.cleanHeroPrompt || ''),
      status: 'completed',
      step: 'completed',
      stepMessage: 'Done',
      scenes: normalizedScenes,
      flowPrompt,
      storyboardPrompt,
      hasCleanHero: Boolean(cleanHeroBase64),
      cleanHeroMimeType,
      cleanHeroChunks,
      hasCleanScene: Boolean(loadedScene),
      cleanSceneMimeType: loadedScene ? loadedScene.mimeType : 'image/jpeg',
      cleanSceneChunks,
      hasStoryboard: Boolean(storyboardBase64),
      storyboardMimeType,
      storyboardChunks,
      storyboardModel,
      lastAdjustment: null,
      adjustmentSummary: null,
      warning: warnings.length ? warnings.join(' ') : null,
      error: null,
      createdAt,
      updatedAt: finishedAt,
      generatedAt: finishedAt,
    };

    await db.upsertStoryboardJob(jobId, finalDoc);
    evictCachedImagesByPrefix(`job:${jobId}:`);
    invalidateUserJobsCache(ownerEmail);

    if (res.writableEnded || res.destroyed) {
      return;
    }
    return res.json(serializeStoryboardJob(finalDoc));
  } catch (err) {
    console.error('Storyboard generate error:', err);
    if (activeJobId) {
      try {
        await db.patchStoryboardJob(activeJobId, {
          status: 'failed',
          step: 'failed',
          stepMessage: 'Failed',
          error: err.message || 'Failed to generate storyboard and prompt.',
          updatedAt: new Date().toISOString(),
        });
      } catch (updateErr) {
        console.warn('Could not persist failed job status:', updateErr.message);
      }
    }
    invalidateUserJobsCache(req.studioAuth?.email);
    if (res.writableEnded || res.destroyed) {
      return;
    }
    return res.status(err.status || 500).json({
      error: err.message || 'Failed to generate storyboard and prompt.',
    });
  }
});

// Surgical in-place adjustment of an existing generated project based on user feedback
app.post('/api/storyboard/jobs/:jobId/adjust', requireAllowedUser, async (req, res) => {
  let activeJobId = null;
  let hadCompletedProject = false;
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server.',
      });
    }

    const ownerEmail = req.studioAuth.email;
    const jobId = String(req.params.jobId || '').trim();
    const adjustment = String(req.body?.adjustment || '').trim().slice(0, 600);

    if (!/^[A-Za-z0-9_-]{6,64}$/.test(jobId)) {
      return res.status(400).json({ error: 'Invalid project ID.' });
    }
    if (!adjustment) {
      return res.status(400).json({ error: 'Please describe what you want to adjust.' });
    }

    const existing = await db.getStoryboardJob(jobId);
    if (!existing) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    if (existing.ownerEmail !== ownerEmail) {
      return res.status(403).json({ error: 'Access denied to adjust this project.' });
    }
    if (existing.status === 'generating') {
      const updatedMs = Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
      if (updatedMs > 0 && Date.now() - updatedMs < STALE_JOB_MS) {
        return res.status(409).json({ error: 'This project is already updating. Please wait a moment.' });
      }
    }
    activeJobId = jobId;
    const jobR2Prefix = `jobs/${jobId}`;
    hadCompletedProject = existing.status === 'completed';

    const sceneCount = ALLOWED_SCENE_COUNTS.has(Number(existing.sceneCount))
      ? Number(existing.sceneCount)
      : 3;
    const durationSec = ALLOWED_DURATIONS.has(Number(existing.durationSec))
      ? Number(existing.durationSec)
      : 8;
    const windows = buildEvenSceneWindows(sceneCount, durationSec);
    const productName = String(existing.productName || 'Product');
    const productTitle = String(existing.productTitle || productName).toUpperCase().slice(0, 48);
    const existingScenes = Array.isArray(existing.scenes) ? existing.scenes : [];
    const existingProductIdentity = String(existing.productIdentity || productName).trim();
    const existingLogoLock = String(
      existing.logoPlacementLock ||
        'Render ONLY the exact logo(s) in their exact count and position shown in the hero reference; keep all remaining product surfaces 100% smooth, plain, and blank with ZERO duplicate, embossed, debossed, secondary, or invented logos anywhere else.'
    ).trim();
    const existingHardwareLock = String(
      existing.hardwareStructureLock ||
        'Preserve the exact product silhouette, attachments, and hardware 1:1 from the hero reference with ZERO morphed, duplicated, or invented parts.'
    ).trim();
    const existingSettingSummary = String(
      existing.settingSummary ||
        SETTING_PRESETS[existing.setting || 'cozy_desk'] ||
        SETTING_PRESETS.cozy_desk
    ).trim();

    // Load all existing visual assets into memory before touching status
    const refMetas = Array.isArray(existing.references) ? existing.references : [];
    const refImageParts = [];
    for (let i = 0; i < refMetas.length; i += 1) {
      const rm = refMetas[i] || {};
      const idx = typeof rm.index === 'number' ? rm.index : i;
      const asset = await loadStoryboardAsset(jobR2Prefix, `ref_${idx}`);
      if (asset) {
        refImageParts.push({
          inlineData: { mimeType: asset.mimeType || rm.mimeType || 'image/jpeg', data: asset.buffer.toString('base64') },
        });
      }
    }

    let existingHeroAsset = null;
    if (existing.hasCleanHero) {
      existingHeroAsset = await loadStoryboardAsset(jobR2Prefix, 'hero');
    }
    let existingSceneAsset = null;
    if (existing.hasCleanScene) {
      existingSceneAsset = await loadStoryboardAsset(jobR2Prefix, 'scene');
    }
    let existingStoryboardAsset = null;
    if (existing.hasStoryboard) {
      existingStoryboardAsset = await loadStoryboardAsset(jobR2Prefix, 'storyboard');
    }

    const existingHeroPart = existingHeroAsset
      ? { inlineData: { mimeType: existingHeroAsset.mimeType, data: existingHeroAsset.buffer.toString('base64') } }
      : null;
    const existingScenePart = existingSceneAsset
      ? { inlineData: { mimeType: existingSceneAsset.mimeType, data: existingSceneAsset.buffer.toString('base64') } }
      : null;
    const existingStoryboardPart = existingStoryboardAsset
      ? {
          inlineData: {
            mimeType: existingStoryboardAsset.mimeType,
            data: existingStoryboardAsset.buffer.toString('base64'),
          },
        }
      : null;

    await db.patchStoryboardJob(jobId, {
      status: 'generating',
      step: 'adjusting',
      stepMessage: 'Step 1: Reading your adjustment & inspecting current visuals...',
      error: null,
      warning: null,
      updatedAt: new Date().toISOString(),
    });
    invalidateUserJobsCache(ownerEmail);

    // Build labeled image order for the vision-grounded adjustment planner
    const plannerParts = [];
    const imageOrderNotes = [];
    if (refImageParts.length > 0) {
      for (const part of refImageParts) plannerParts.push(part);
      imageOrderNotes.push(`Images 1-${refImageParts.length}: Original Product Reference photo(s).`);
    }
    let imgCursor = refImageParts.length + 1;
    if (existingScenePart) {
      plannerParts.push(existingScenePart);
      imageOrderNotes.push(`Image ${imgCursor}: Current Clean 9:16 Background Scene.`);
      imgCursor += 1;
    }
    if (existingHeroPart) {
      plannerParts.push(existingHeroPart);
      imageOrderNotes.push(`Image ${imgCursor}: Current Clean 9:16 Hands-Free Product Thumbnail.`);
      imgCursor += 1;
    }
    if (existingStoryboardPart) {
      plannerParts.push(existingStoryboardPart);
      imageOrderNotes.push(`Image ${imgCursor}: Current Product Storyboard sheet (what the user is reviewing).`);
      imgCursor += 1;
    }

    const currentStateJson = JSON.stringify(
      {
        productName,
        productTitle,
        sceneCount,
        durationSec,
        productIdentity: existingProductIdentity,
        logoPlacementLock: existingLogoLock,
        hardwareStructureLock: existingHardwareLock,
        settingSummary: existingSettingSummary,
        cleanHeroPrompt: String(existing.cleanHeroPromptText || ''),
        scenes: existingScenes,
      },
      null,
      2
    );

    const adjustInstruction = `You are a senior commercial product video director refining an ALREADY GENERATED vertical 9:16 product storyboard & Google Flow project based on the user's feedback.

Attached images in order:
${imageOrderNotes.join('\n') || 'None'}

Current project JSON:
${currentStateJson}

USER'S ADJUSTMENT REQUEST (HIGHEST PRIORITY — APPLY PRECISELY):
"${adjustment}"

DECISION & REFINEMENT RULES:
1. SURGICAL PRECISION: Change ONLY what the user asked to adjust, and keep all untouched scenes, product details, and styling 1:1 with the current project!
2. SMART ASSET TARGETING (avoid unnecessary regenerations):
   - Set "updateHero": true ONLY if:
     (a) the user specifically asks to change the thumbnail/hero image, overall framing/zoom of all generated images, product placement/angle in the thumbnail, or lighting/background across the whole project, OR
     (b) there is currently NO Clean 9:16 Thumbnail attached.
     If the user ONLY mentions specific storyboard scene(s) (e.g. "scene 3 in storyboard is too zoomed in, move it farther away"), set "updateHero": false so the existing Clean 9:16 Thumbnail stays untouched!
   - Set "updateStoryboard": true whenever any scene visual, framing, zoom/distance, angle, pose, prop, composition, or hero changed, OR when there is currently no storyboard. Set "updateStoryboard": false ONLY if the user explicitly asks for a text-only or camera-motion wording change in the Flow prompt with zero visual change to any still frame.
3. EXACT SCENE COUNT & TIMESTAMPS: Keep EXACTLY ${sceneCount} scenes with these exact time windows:
${windows.map((w) => `  - Scene ${w.number}: ${w.labelRange} (Flow: ${w.flowRange})`).join('\n')}
4. STRICT FIDELITY & ZERO-INVENTION:
   - Never add extra logos, duplicate products, extra rims/caps/parts, or unshown open states/liquids unless shown in references or explicitly requested by the user's adjustment.
   - Keep Clean Hero Thumbnail 100% hands-free and people-free.
   - Keep camera motion strictly calm 3-axis motorized gimbal (never handheld/shake/zoom pumping).
   - Keep Flow prompts 100% visual-only (zero audio/SFX/music instructions).
   - Keep every scene panel strictly vertical 9:16 portrait framing.

Return STRICT JSON ONLY (no markdown fences) matching this exact schema:
{
  "updateHero": false,
  "updateStoryboard": true,
  "heroEditInstruction": "Concise visual edit instruction for revising the 9:16 Clean Hero Thumbnail (empty string if updateHero is false)",
  "storyboardEditInstruction": "Concise visual edit instruction specifying exactly which panel(s) stay identical to the previous storyboard and what specifically changes (empty string if updateStoryboard is false)",
  "adjustmentSummary": "1 crisp user-facing sentence summarizing what was updated (e.g. 'Pulled Scene 03 farther back in the storyboard and Flow prompt while keeping the Clean Thumbnail and Scenes 01–02 unchanged.')",
  "productIdentity": "Strict 1-2 sentence exact visual description of the product",
  "logoPlacementLock": "Strict 1-sentence exact logo placement & blank negative space lock",
  "hardwareStructureLock": "Strict 1-sentence exact hardware & silhouette lock",
  "settingSummary": "Concise 1-sentence cohesive environment & lighting description",
  "hasInUseReference": false,
  "cleanHeroPrompt": "Detailed photorealistic 9:16 vertical 100% hands-free hero photo prompt incorporating any hero adjustment",
  "scenes": [
    {
      "number": "01",
      "timestamp": "0:00 - 0:02.7",
      "flowRange": "00:00-00:02.7",
      "title": "SHORT UPPERCASE SCENE TITLE",
      "includesHumanUse": false,
      "visualDescription": "Detailed photorealistic 9:16 portrait still-frame description",
      "shot": "e.g. Medium wide / Wide establishing shot / Close-up detail",
      "angle": "e.g. Eye-level / 45-deg elevated",
      "action": "Short 3-axis gimbal motion note (5-10 words)",
      "transition": "Clean hard cut (or Hold final frame for last scene)",
      "flowScenePrompt": "1-2 sentences describing the calm 3-axis gimbal movement and framing"
    }
  ]
}`;

    plannerParts.push({ text: adjustInstruction });

    const plannerModels = ['gemini-2.5-flash', 'gemini-3.5-flash'];
    let plan = null;
    let plannerErr = null;
    for (const pm of plannerModels) {
      try {
        const planResp = await callGeminiGenerateContent(
          apiKey,
          pm,
          {
            contents: [{ parts: plannerParts }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.35,
            },
          },
          45_000
        );
        const rawText = (planResp?.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || '')
          .join('')
          .trim();
        const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
        plan = JSON.parse(cleaned);
        if (plan && Array.isArray(plan.scenes) && plan.scenes.length > 0) {
          break;
        }
      } catch (err) {
        plannerErr = err;
      }
    }

    if (!plan || !Array.isArray(plan.scenes) || plan.scenes.length === 0) {
      throw plannerErr || new Error('Gemini could not plan the requested adjustment.');
    }

    const updateHero = Boolean(plan.updateHero) || !existingHeroPart;
    const updateStoryboard = plan.updateStoryboard !== false || !existingStoryboardPart;
    const heroEditInstruction = String(plan.heroEditInstruction || adjustment).trim();
    const storyboardEditInstruction = String(plan.storyboardEditInstruction || adjustment).trim();
    const adjustmentSummary = String(
      plan.adjustmentSummary || `Applied your adjustment: "${adjustment.slice(0, 120)}"`
    ).trim();

    const normalizedScenes = windows.map((w, idx) => {
      const src = plan.scenes[idx] || existingScenes[idx] || plan.scenes[plan.scenes.length - 1] || {};
      const isLast = idx === windows.length - 1;
      return {
        number: w.number,
        timestamp: w.labelRange,
        flowRange: w.flowRange,
        title: String(src.title || `SCENE ${w.number}`).toUpperCase().slice(0, 40),
        includesHumanUse: Boolean(src.includesHumanUse),
        visualDescription: String(src.visualDescription || `Clean photorealistic commercial view of ${productName}.`),
        shot: String(src.shot || (idx === 0 ? 'Medium wide' : 'Close-up detail')),
        angle: String(src.angle || 'Eye-level'),
        action: String(src.action || 'Slow steady 3-axis gimbal glide').replace(/handheld/gi, '3-axis gimbal'),
        transition: isLast ? 'Hold final frame' : 'Clean hard cut',
        flowScenePrompt: String(
          src.flowScenePrompt ||
            src.action ||
            'Calm, slow steady 3-axis gimbal movement keeping the product completely sharp and unchanged.'
        ).replace(/handheld/gi, '3-axis gimbal'),
      };
    });

    const hasInUseStoryboardScene =
      Boolean(plan.hasInUseReference) || normalizedScenes.some((s) => s.includesHumanUse);
    const productIdentity = String(plan.productIdentity || existingProductIdentity).trim();
    const logoPlacementLock = String(plan.logoPlacementLock || existingLogoLock).trim();
    const hardwareStructureLock = String(plan.hardwareStructureLock || existingHardwareLock).trim();
    const settingSummary = String(plan.settingSummary || existingSettingSummary).trim();
    const cleanHeroPromptText = String(plan.cleanHeroPrompt || existing.cleanHeroPromptText || '').trim();

    const sequenceChain = normalizedScenes.map((s) => s.number).join(' -> ');
    const flowLines = normalizedScenes.map((s, idx) => {
      const prefix = idx === 0 ? `Scene ${s.number}:` : `CLEAN HARD CUT to Scene ${s.number}:`;
      return `- [${s.flowRange}] ${prefix} ${s.flowScenePrompt}`;
    });
    const flowEnvironmentClause = existingScenePart
      ? `Keep the exact product from the attached Product Hero Thumbnail (${productIdentity}) and the exact background environment, surface, and lighting from the attached Clean Background Scene (${settingSummary}) 100% consistent across every shot.`
      : `Keep the exact product (${productIdentity}) and cohesive visual aesthetic (${settingSummary}) 100% consistent across every shot.`;
    const flowPrompt = [
      `Produce a continuous full-screen 9:16 commercial product video containing ONLY the exact ${sceneCount} scene${sceneCount === 1 ? '' : 's'} shown in the attached Product Storyboard in strict chronological order (${sequenceChain}). Render every shot edge-to-edge full-screen with no storyboard borders, no grid lines, no on-screen text, no extra scenes, and no whip or mirror transitions. Filmed on a heavy professional 3-axis motorized gimbal with calm, slow, constant-speed motion, locked level horizon, zero camera shake, and zero zoom pumping. ${flowEnvironmentClause}`,
      `Strict branding, hardware & state lock: ONLY ONE instance of the product exists in any shot — never clone or duplicate the product, never invent extra caps, rims, liquids, props, or unshown product states, and keep any explicitly shown secondary prop plain and completely unbranded. ${logoPlacementLock} ${hardwareStructureLock}`,
      ...flowLines,
    ].join('\n');

    const imageModels = ['gemini-nano-banana-3', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image'];
    const totalSteps = 1 + (updateHero ? 1 : 0) + (updateStoryboard ? 1 : 0);
    let currentStep = 1;

    let activeHeroPart = existingHeroPart;
    let hasCleanHero = Boolean(existing.hasCleanHero && existingHeroAsset);
    let cleanHeroMimeType = existing.cleanHeroMimeType || 'image/jpeg';
    let cleanHeroChunks = Number(existing.cleanHeroChunks || 0);
    let heroWarning = null;

    if (updateHero) {
      currentStep += 1;
      await db.patchStoryboardJob(jobId, {
        step: 'generating_hero',
        stepMessage: `Step ${currentStep}/${totalSteps}: Updating Clean 9:16 Thumbnail...`,
        scenes: normalizedScenes,
        flowPrompt,
        updatedAt: new Date().toISOString(),
      });

      const heroEditClause = existingHeroPart
        ? ` The FINAL attached image is the PREVIOUS 9:16 thumbnail to revise — keep the exact product identity and scene cohesive while STRICTLY applying this adjustment: ${heroEditInstruction} (User feedback: "${adjustment}").`
        : ` STRICTLY apply this user request: ${heroEditInstruction} (User feedback: "${adjustment}").`;

      const cleanHeroPrompt = existingScenePart
        ? `Photorealistic 9:16 vertical product hero photograph placing the EXACT product from the product reference image(s) (${productIdentity}) standing/resting neatly upright on the empty foreground surface of the attached Clean Background Scene image (${settingSummary}). ${cleanHeroPromptText}${heroEditClause} STRICT REQUIREMENTS: Match the attached Clean Background Scene 1:1. Completely remove any hands, fingers, arms, tattoos, clothing, or people — this MUST be a 100% hands-free, people-free studio product photograph. Preserve the exact product 1:1 with zero invented parts. ${logoPlacementLock} ${hardwareStructureLock} Realistic soft grounded contact shadow, generous breathing room, no text overlays, no watermarks.`
        : `Photorealistic 9:16 vertical product hero photograph of the EXACT product from the product reference image(s) (${productIdentity}) standing/resting neatly upright on the surface in this cohesive setting: ${settingSummary}. ${cleanHeroPromptText}${heroEditClause} STRICT REQUIREMENTS: Completely remove any hands, fingers, arms, tattoos, clothing, or people — this MUST be a 100% hands-free, people-free studio product photograph. Preserve the exact product 1:1 with zero invented parts. ${logoPlacementLock} ${hardwareStructureLock} Generous breathing room around the product, realistic soft grounded contact shadow, creamy f/1.4 shallow depth of field, clean clutter-free background, no text overlays, no watermarks.`;

      const heroInputParts = [
        ...refImageParts,
        ...(existingScenePart ? [existingScenePart] : []),
        ...(existingHeroPart ? [existingHeroPart] : []),
        { text: cleanHeroPrompt },
      ];

      let newHeroBase64 = null;
      let newHeroMimeType = 'image/jpeg';
      for (const imModel of imageModels) {
        try {
          const heroResp = await callGeminiGenerateContent(
            apiKey,
            imModel,
            {
              contents: [{ parts: heroInputParts }],
              generationConfig: {
                responseModalities: ['IMAGE', 'TEXT'],
                imageConfig: { aspectRatio: '9:16' },
              },
            },
            75_000
          );
          const parts = heroResp?.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find((p) => p.inlineData && p.inlineData.data);
          if (imgPart) {
            newHeroMimeType = imgPart.inlineData.mimeType || 'image/jpeg';
            newHeroBase64 = imgPart.inlineData.data;
            break;
          }
        } catch (err) {
          console.warn(`Adjusted clean hero generation failed on ${imModel}:`, err.message);
          heroWarning = err.message || 'Clean hero update failed.';
        }
      }

      if (newHeroBase64) {
        cleanHeroChunks = await replaceStoryboardAsset(
          jobR2Prefix,
          'hero',
          cleanHeroChunks,
          newHeroMimeType,
          newHeroBase64
        );
        cleanHeroMimeType = newHeroMimeType;
        hasCleanHero = true;
        activeHeroPart = { inlineData: { mimeType: newHeroMimeType, data: newHeroBase64 } };
      }
    }

    const panelSpecs = normalizedScenes
      .map(
        (s) =>
          `Panel ${s.number} (${s.number} | ${s.timestamp} | ${s.title}): ${s.visualDescription} Notes: SHOT: ${s.shot} | ANGLE: ${s.angle} | ACTION: ${s.action} | TRANSITION: ${s.transition}.`
      )
      .join('\n');

    const humanRuleForBoard = hasInUseStoryboardScene
      ? 'For product-only panels, keep the frame strictly hands-free resting on the surface; for worn or in-use panels specified below, render natural faceless (neck-down) lifestyle wearing/use matching the reference scale and fit with zero identifiable faces'
      : 'with ZERO hands, ZERO people, ZERO arms, and ZERO hallucinated parts, placed cleanly on the surface';

    const closingBoardStyle = hasInUseStoryboardScene
      ? 'photorealistic commercial product & faceless lifestyle photography inside every panel'
      : '100% hands-free photorealistic product photography inside every panel';

    const anchorNote = [
      activeHeroPart ? 'matching the attached clean hands-free product hero image 1:1 for product accuracy' : '',
      existingScenePart ? 'and strictly matching the attached Clean Background Scene image 1:1 for surface, backdrop, and lighting' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const storyboardAspectRatio = getStoryboardAspectRatio(sceneCount);
    const revisionDirective = existingStoryboardPart
      ? ` REVISION INSTRUCTION (CRITICAL): The FINAL attached image is the PREVIOUS storyboard sheet. Preserve untouched panels, product details, and cohesive aesthetic 1:1 from that previous storyboard, and STRICTLY apply this user adjustment: ${storyboardEditInstruction} (User feedback: "${adjustment}").`
      : ` USER ADJUSTMENT TO APPLY STRICTLY: ${storyboardEditInstruction} (User feedback: "${adjustment}").`;

    const storyboardPrompt = `A sleek, ultra-clean VERTICAL PORTRAIT (${storyboardAspectRatio}) commercial production sheet titled at the top in crisp refined typography: 'PRODUCT STORYBOARD' with subtitle '${productTitle}' on the left and '${sceneCount} ${sceneCount === 1 ? 'SCENE' : 'SCENES'} | 9:16 PORTRAIT | ${durationSec} SECONDS' on the right, on a clean dark charcoal-black matte background. Arrange ${describeGridLayout(sceneCount)}. STRICT ORIENTATION LOCK: BOTH the overall sheet AND every individual scene photo panel MUST be strictly VERTICAL 9:16 PORTRAIT (taller than wide) — NEVER draw horizontal, widescreen, or landscape photo panels.${revisionDirective} Every panel features ONLY ONE instance of the EXACT product from the attached reference image(s) (${productIdentity}) with strict 1:1 fidelity (${humanRuleForBoard}) in the exact cohesive environment (${settingSummary})${anchorNote ? `, ${anchorNote}` : ''}. ${logoPlacementLock} ${hardwareStructureLock} Any secondary prop or pouring source must be plain and completely unbranded:
${panelSpecs}
Ultra-clean vertical portrait commercial agency storyboard layout, ONLY ${sceneCount} tall vertical 9:16 portrait panel${sceneCount === 1 ? '' : 's'} total, ${closingBoardStyle}, comfortable breathing room around the product, legible clean minimalist English typography, zero typos, zero landscape frames, zero extra panels, zero watermarks.`;

    let hasStoryboard = Boolean(existing.hasStoryboard && existingStoryboardAsset);
    let storyboardMimeType = existing.storyboardMimeType || 'image/jpeg';
    let storyboardChunks = Number(existing.storyboardChunks || 0);
    let storyboardModel = existing.storyboardModel || null;
    let imageWarning = null;

    if (updateStoryboard) {
      currentStep += 1;
      await db.patchStoryboardJob(jobId, {
        step: 'generating_storyboard',
        stepMessage: `Step ${currentStep}/${totalSteps}: Updating Portrait Storyboard...`,
        scenes: normalizedScenes,
        flowPrompt,
        hasCleanHero,
        cleanHeroMimeType,
        cleanHeroChunks,
        updatedAt: new Date().toISOString(),
      });

      const storyboardRefParts = [
        ...(activeHeroPart ? [activeHeroPart] : []),
        ...(existingScenePart ? [existingScenePart] : []),
        ...refImageParts,
        ...(existingStoryboardPart ? [existingStoryboardPart] : []),
      ];

      let newStoryboardBase64 = null;
      let newStoryboardMimeType = 'image/jpeg';
      let newStoryboardModel = storyboardModel;

      for (const imModel of imageModels) {
        try {
          const imgResp = await callGeminiGenerateContent(
            apiKey,
            imModel,
            {
              contents: [{ parts: [...storyboardRefParts, { text: storyboardPrompt }] }],
              generationConfig: {
                responseModalities: ['IMAGE', 'TEXT'],
                imageConfig: { aspectRatio: storyboardAspectRatio },
              },
            },
            90_000
          );
          const parts = imgResp?.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find((p) => p.inlineData && p.inlineData.data);
          if (imgPart) {
            newStoryboardMimeType = imgPart.inlineData.mimeType || 'image/jpeg';
            newStoryboardBase64 = imgPart.inlineData.data;
            newStoryboardModel = imModel;
            break;
          }
        } catch (err) {
          console.warn(`Adjusted storyboard image generation failed on ${imModel}:`, err.message);
          imageWarning = err.message || 'Storyboard image update failed.';
        }
      }

      if (newStoryboardBase64) {
        storyboardChunks = await replaceStoryboardAsset(
          jobR2Prefix,
          'storyboard',
          storyboardChunks,
          newStoryboardMimeType,
          newStoryboardBase64
        );
        storyboardMimeType = newStoryboardMimeType;
        storyboardModel = newStoryboardModel;
        hasStoryboard = true;
      }
    }

    const warnings = [];
    if (updateHero && heroWarning && !activeHeroPart) {
      warnings.push(`Clean Thumbnail update failed (${heroWarning}); kept previous thumbnail if available.`);
    } else if (updateHero && heroWarning && existingHeroPart === activeHeroPart) {
      warnings.push(`Clean Thumbnail could not be regenerated (${heroWarning}); kept previous Clean Thumbnail.`);
    }
    if (updateStoryboard && imageWarning && !hasStoryboard) {
      warnings.push(`Storyboard update failed (${imageWarning}).`);
    } else if (updateStoryboard && imageWarning) {
      warnings.push(`Storyboard could not be regenerated (${imageWarning}); kept previous Storyboard image.`);
    }

    const finishedAt = new Date().toISOString();
    const updatedDoc = {
      ...existing,
      jobId,
      ownerEmail,
      productName,
      productTitle,
      sceneCount,
      durationSec,
      productIdentity,
      logoPlacementLock,
      hardwareStructureLock,
      settingSummary,
      cleanHeroPromptText,
      status: 'completed',
      step: 'completed',
      stepMessage: 'Done',
      scenes: normalizedScenes,
      flowPrompt,
      storyboardPrompt: updateStoryboard ? storyboardPrompt : existing.storyboardPrompt || storyboardPrompt,
      hasCleanHero,
      cleanHeroMimeType,
      cleanHeroChunks,
      hasStoryboard,
      storyboardMimeType,
      storyboardChunks,
      storyboardModel,
      lastAdjustment: adjustment,
      adjustmentSummary,
      warning: warnings.length ? warnings.join(' ') : null,
      error: null,
      updatedAt: finishedAt,
      generatedAt: finishedAt,
    };

    await db.upsertStoryboardJob(jobId, updatedDoc);
    if (updateHero) evictCachedImagesByPrefix(`job:${jobId}:hero`);
    if (updateStoryboard) evictCachedImagesByPrefix(`job:${jobId}:storyboard`);
    invalidateUserJobsCache(ownerEmail);

    if (res.writableEnded || res.destroyed) {
      return;
    }
    return res.json(serializeStoryboardJob(updatedDoc));
  } catch (err) {
    console.error('Storyboard adjust error:', err);
    if (activeJobId) {
      try {
        if (hadCompletedProject) {
          await db.patchStoryboardJob(activeJobId, {
            status: 'completed',
            step: 'completed',
            stepMessage: 'Done',
            warning: `Adjustment failed (${err.message || 'server error'}); your previous images and prompt were preserved.`,
            error: null,
            updatedAt: new Date().toISOString(),
          });
        } else {
          await db.patchStoryboardJob(activeJobId, {
            status: 'failed',
            step: 'failed',
            stepMessage: 'Failed',
            error: err.message || 'Failed to adjust project.',
            updatedAt: new Date().toISOString(),
          });
        }
      } catch (updateErr) {
        console.warn('Could not restore job status after adjust error:', updateErr.message);
      }
    }
    invalidateUserJobsCache(req.studioAuth?.email);
    if (res.writableEnded || res.destroyed) {
      return;
    }
    return res.status(err.status || 500).json({
      error: err.message || 'Failed to adjust project.',
    });
  }
});

const distDir = path.join(__dirname, 'dist');
const distIndexPath = path.join(distDir, 'index.html');
const mediaDir = path.join(__dirname, 'public', 'media');

app.use(
  '/media',
  requireAllowedUser,
  (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  },
  express.static(mediaDir, { etag: false })
);
if (fs.existsSync(distIndexPath)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(distIndexPath);
  });
} else {
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });
}

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Creator Studio Board running at http://localhost:${port}`);
});
