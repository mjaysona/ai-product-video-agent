import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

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
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'mjayson.a@gmail.com').toLowerCase();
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
app.use(express.json({ limit: '2mb' }));

// ---- Single Source of Truth Allowlist (Firestore: /allowed_users/<lowercase_email>) ----

const SESSION_COOKIE_NAME = '__session';
const SESSION_MAX_AGE_MS = 5 * 24 * 60 * 60 * 1000; // 5 days
const ALLOWLIST_CACHE_TTL_MS = 30_000;
const allowlistCache = new Map(); // email -> { allowed, role, expiresAt }

async function getAllowlistRecord(email, { bypassCache = false } = {}) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return { allowed: false, role: null };
  const now = Date.now();
  if (!bypassCache) {
    const cached = allowlistCache.get(normalized);
    if (cached && cached.expiresAt > now) {
      return { allowed: cached.allowed, role: cached.role };
    }
  }
  const snap = await adminDb.collection('allowed_users').doc(normalized).get();
  const data = snap.exists ? snap.data() || {} : null;
  const allowed = Boolean(snap.exists && data && data.enabled !== false);
  const role = allowed ? String(data.role || 'viewer').toLowerCase() : null;
  allowlistCache.set(normalized, { allowed, role, expiresAt: now + ALLOWLIST_CACHE_TTL_MS });
  return { allowed, role };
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
    const docRef = adminDb.collection('_internal').doc('session_secret');
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data()?.key : null;
    if (typeof existing === 'string' && existing.length >= 32) {
      return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    await docRef.set(
      { key: generated, createdAt: new Date().toISOString() },
      { merge: true }
    );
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
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ allowed: false, error: 'Missing Google sign-in token.' });
    }
    const idToken = authHeader.slice(7).trim();
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = (decoded.email || '').trim().toLowerCase();
    if (!decoded.email_verified || !email) {
      res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0, req));
      return res.status(403).json({
        allowed: false,
        email: email || null,
        error: 'A verified Google email is required.',
      });
    }
    const record = await getAllowlistRecord(email, { bypassCache: true });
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

// Editor plans & proxy metadata for a product slug (allowlisted users only)
app.get('/api/editor/plans/:slug', requireAllowedUser, (req, res) => {
  const slug = String(req.params.slug || '');
  if (!/^[a-z0-9_-]+$/.test(slug) || !editorPlans[slug]) {
    return res.status(404).json({ error: 'Editor plan not found for this product.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.json(editorPlans[slug]);
});

// Direct native thumbnail download (allowlisted users only)
app.get('/api/thumbnails/:slug/:filename', requireAllowedUser, (req, res) => {
  const slug = String(req.params.slug || '');
  const filename = String(req.params.filename || '');
  if (!/^[a-z0-9_-]+$/.test(slug) || !/^[A-Za-z0-9_.-]+\.jpg$/i.test(filename)) {
    return res.status(400).json({ error: 'Invalid thumbnail path.' });
  }
  const filePath = path.join(__dirname, 'public', 'media', 'thumbnails', slug, filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Thumbnail not found.' });
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.query.download === '1' || req.query.download === 'true') {
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  }
  return res.sendFile(filePath);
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
  if (!/^[A-Za-z0-9_-]+$/.test(driveFileId) || !allowedDriveVideoIds.has(driveFileId)) {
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
  const snap = await adminDb.collection('tiktok_accounts').doc('config').get();
  const data = snap.exists ? snap.data() || {} : {};
  return {
    clientKey: data.clientKey || process.env.TIKTOK_CLIENT_KEY || '',
    clientSecret: data.clientSecret || process.env.TIKTOK_CLIENT_SECRET || '',
  };
}

async function getTikTokAccountRecord(account) {
  const acctId = normalizeAccountId(account);
  if (!acctId) return null;
  const snap = await adminDb.collection('tiktok_accounts').doc(acctId).get();
  const data = snap.exists ? snap.data() || {} : {};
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
  await adminDb
    .collection('tiktok_accounts')
    .doc(acctId)
    .set(
      {
        kind: 'account',
        ownerEmail: OWNER_EMAIL,
        account: acctId,
        ...fields,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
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

async function buildTikTokStatusPayload() {
  const { clientKey, clientSecret } = await getTikTokAppConfig();
  const hasClientCredentials = Boolean(clientKey && clientSecret);
  const snap = await adminDb.collection('tiktok_accounts').get();
  const accountMap = new Map();

  for (const docSnap of snap.docs) {
    if (docSnap.id === 'config') continue;
    const d = docSnap.data() || {};
    accountMap.set(docSnap.id, {
      account: docSnap.id,
      displayName: d.displayName || `Account ${docSnap.id}`,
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

  return {
    ok: true,
    hasClientCredentials,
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
    const payload = await buildTikTokStatusPayload();
    return res.json(payload);
  } catch (err) {
    const status = err.status || 401;
    return res.status(status).json({ error: err.message || 'Unauthorized.' });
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
      await adminDb
        .collection('tiktok_accounts')
        .doc('config')
        .set(
          {
            kind: 'app_config',
            ownerEmail: OWNER_EMAIL,
            ...appCfg,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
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

// Authenticated real TikTok Draft Upload endpoint (streams MP4 from Drive -> TikTok Inbox)
app.post('/api/tiktok/upload-draft', async (req, res) => {
  try {
    const caller = await verifyOwner(req);
    const { productDocId, postId, account, driveFileId, durationKey } = req.body || {};
    const acctId = normalizeAccountId(account);
    const cutKey = ['short', 'normal', 'long'].includes(String(durationKey || '').toLowerCase())
      ? String(durationKey).toLowerCase()
      : 'normal';

    if (!productDocId || !postId || !acctId || !driveFileId) {
      return res.status(400).json({ error: 'Missing required fields (productDocId, postId, account, driveFileId).' });
    }
    if (!/^[A-Za-z0-9_-]+$/.test(String(driveFileId)) || !allowedDriveVideoIds.has(String(driveFileId))) {
      return res.status(400).json({ error: 'Invalid or unrecognized Drive video ID.' });
    }

    // Verify caller owns the target product document in Firestore
    const docRef = adminDb.collection('products').doc(String(productDocId));
    const snap = await docRef.get();
    if (!snap.exists || snap.data()?.ownerId !== caller.uid) {
      return res.status(403).json({ error: 'You do not have permission to update this product.' });
    }

    let { accessToken, displayName } = await ensureValidTikTokAccessToken(acctId, false);
    if (!accessToken) {
      return res.status(409).json({
        code: 'tiktok_not_connected',
        error: `Account ${acctId} is not connected yet. Open "TikTok Accounts" in the top bar to connect it.`,
      });
    }

    // Download MP4 from Google Drive
    const driveUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveFileId)}&export=download&confirm=t`;
    const fileResp = await fetch(driveUrl, { redirect: 'follow' });
    if (!fileResp.ok) {
      return res.status(502).json({ error: `Could not fetch video from Google Drive (HTTP ${fileResp.status}).` });
    }
    const contentType = fileResp.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      return res.status(502).json({
        error: 'Google Drive returned a login/confirmation page instead of the MP4. Ensure the file is link-shared.',
      });
    }
    const videoBuf = Buffer.from(await fileResp.arrayBuffer());
    const videoSize = videoBuf.length;
    if (videoSize <= 0) {
      return res.status(502).json({ error: 'Downloaded video from Drive was empty.' });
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
        return res.status(429).json({
          code: errCode,
          error: `TikTok inbox limit reached for ${displayName || `Account ${acctId}`} (~5 unopened draft notifications). Open TikTok → Inbox → System Notifications to clear pending drafts, then retry.`,
        });
      }
      return res.status(502).json({
        code: errCode || 'init_failed',
        error: initJson?.error?.message || `TikTok upload init failed (HTTP ${initResp.status}).`,
      });
    }

    const publishId = initJson.data?.publish_id;
    const uploadUrl = initJson.data?.upload_url;
    if (!publishId || !uploadUrl) {
      return res.status(502).json({ error: 'TikTok did not return upload_url or publish_id.' });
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
        return res.status(502).json({ error: `TikTok chunk ${i + 1}/${totalChunks} failed (HTTP ${putResp.status}).` });
      }
      offset = end + 1;
    }

    // Poll TikTok draft status (up to 90s)
    let finalStatus = 'PROCESSING_UPLOAD';
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const stResp = await fetch(TIKTOK_STATUS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({ publish_id: publishId }),
      });
      const stJson = await stResp.json();
      finalStatus = stJson.data?.status || finalStatus;
      if (finalStatus === 'SEND_TO_USER_INBOX' || finalStatus === 'PUBLISH_COMPLETE') {
        break;
      }
      if (finalStatus === 'FAILED') {
        return res.status(502).json({ error: `TikTok processing failed: ${JSON.stringify(stJson.data)}` });
      }
      await new Promise((r) => setTimeout(r, 2500));
    }

    // Persist draft status directly in Firestore
    const existing = snap.data();
    const uploadedAt = new Date().toISOString();
    const updatedPosts = (existing.posts || []).map((p) => {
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
    await docRef.update({
      posts: updatedPosts,
      updatedAt: uploadedAt,
    });

    return res.json({
      ok: true,
      publishId,
      status: finalStatus,
      durationKey: cutKey,
      displayName: displayName || `Account ${acctId}`,
    });
  } catch (err) {
    console.error('Upload draft error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Upload failed.' });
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
