import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);
const initialCatalog = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'data', 'initial-catalog.json'), 'utf8')
);

const allowedDriveVideoIds = new Set();
for (const prod of initialCatalog) {
  for (const post of prod.posts || []) {
    if (post.driveFileId) allowedDriveVideoIds.add(post.driveFileId);
    if (post.shortDriveFileId) allowedDriveVideoIds.add(post.shortDriveFileId);
    if (post.normalDriveFileId) allowedDriveVideoIds.add(post.normalDriveFileId);
    if (post.longDriveFileId) allowedDriveVideoIds.add(post.longDriveFileId);
  }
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
const MIN_CHUNK_SIZE = 5 * 1024 * 1024;
const MAX_SINGLE_CHUNK_SIZE = 64 * 1024 * 1024;
const MULTIPART_CHUNK_SIZE = 10 * 1024 * 1024;

const app = express();
app.use(express.json({ limit: '2mb' }));

// Public Firebase Web SDK config (safe client config)
app.get('/firebase-applet-config.json', (_req, res) => {
  res.json(firebaseConfig);
});

// Read-only catalog preview so first-time visitors see the board before sign-in
app.get('/api/catalog/preview', (_req, res) => {
  res.json({
    products: initialCatalog,
    tiktokDirectEnabled: Boolean(
      process.env.TIKTOK_ACCESS_TOKEN_1 ||
      process.env.TIKTOK_ACCESS_TOKEN_2 ||
      process.env.TIKTOK_ACCESS_TOKEN_3
    ),
  });
});

// Direct native thumbnail download (Content-Disposition: attachment)
app.get('/api/thumbnails/:slug/:filename', (req, res) => {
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
  if (req.query.download === '1' || req.query.download === 'true') {
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  }
  return res.sendFile(filePath);
});

const MAX_STREAM_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB (well under Cloud Run's 32 MiB response cap)

function buildBoundedRangeHeader(rawRange) {
  if (!rawRange || typeof rawRange !== 'string') {
    return `bytes=0-${MAX_STREAM_CHUNK_BYTES - 1}`;
  }
  const m = rawRange.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) {
    return `bytes=0-${MAX_STREAM_CHUNK_BYTES - 1}`;
  }
  const [, startStr, endStr] = m;
  // Suffix range e.g. bytes=-65536
  if (!startStr && endStr) {
    const suffix = Math.min(Number(endStr), MAX_STREAM_CHUNK_BYTES);
    return `bytes=-${Math.max(1, suffix)}`;
  }
  const start = Math.max(0, Number(startStr || 0));
  const maxEnd = start + MAX_STREAM_CHUNK_BYTES - 1;
  const end = endStr ? Math.min(Number(endStr), maxEnd) : maxEnd;
  return `bytes=${start}-${Math.max(start, end)}`;
}

// Stream allowlisted Google Drive MP4s in bounded <= 4 MiB HTTP 206 chunks for native HTML5 playback
app.get('/api/videos/stream/:driveFileId', async (req, res) => {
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
    res.setHeader('Cache-Control', 'private, max-age=3600');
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

async function getTikTokToken(account) {
  const suffix = `_${String(account).toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  let accessToken = process.env[`TIKTOK_ACCESS_TOKEN${suffix}`] || '';
  const refreshToken = process.env[`TIKTOK_REFRESH_TOKEN${suffix}`] || '';
  const clientKey = process.env.TIKTOK_CLIENT_KEY || '';
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET || '';

  if (!accessToken && refreshToken && clientKey && clientSecret) {
    const resp = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });
    const data = await resp.json();
    if (data.access_token) {
      accessToken = data.access_token;
      process.env[`TIKTOK_ACCESS_TOKEN${suffix}`] = accessToken;
    }
  }
  return { accessToken, refreshToken, clientKey, clientSecret, suffix };
}

async function refreshTikTokToken(account) {
  const suffix = `_${String(account).toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  const refreshToken = process.env[`TIKTOK_REFRESH_TOKEN${suffix}`] || '';
  const clientKey = process.env.TIKTOK_CLIENT_KEY || '';
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET || '';
  if (!refreshToken || !clientKey || !clientSecret) return '';
  const resp = await fetch(TIKTOK_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });
  const data = await resp.json();
  if (data.access_token) {
    process.env[`TIKTOK_ACCESS_TOKEN${suffix}`] = data.access_token;
    return data.access_token;
  }
  return '';
}

async function verifyCaller(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    throw new Error('Missing sign-in token.');
  }
  const idToken = header.slice(7).trim();
  const decoded = await adminAuth.verifyIdToken(idToken);
  return decoded;
}

// Authenticated real TikTok Draft Upload endpoint (streams MP4 from Drive -> TikTok Inbox)
app.post('/api/tiktok/upload-draft', async (req, res) => {
  try {
    const caller = await verifyCaller(req);
    if (OWNER_EMAIL && (caller.email || '').toLowerCase() !== OWNER_EMAIL) {
      return res.status(403).json({ error: 'Only the workspace owner can upload drafts to TikTok.' });
    }

    const { productDocId, postId, account, driveFileId } = req.body || {};
    if (!productDocId || !postId || !account || !driveFileId) {
      return res.status(400).json({ error: 'Missing required fields (productDocId, postId, account, driveFileId).' });
    }
    if (!/^[A-Za-z0-9_-]+$/.test(String(driveFileId))) {
      return res.status(400).json({ error: 'Invalid Drive file ID.' });
    }

    // Verify caller owns the target product document in Firestore
    const docRef = adminDb.collection('products').doc(String(productDocId));
    const snap = await docRef.get();
    if (!snap.exists || snap.data()?.ownerId !== caller.uid) {
      return res.status(403).json({ error: 'You do not have permission to update this product.' });
    }

    let { accessToken } = await getTikTokToken(account);
    if (!accessToken) {
      return res.status(503).json({
        error: `Direct TikTok upload is not connected on this server for Account ${account} yet. Use "Copy Upload Prompt" to upload via chat.`,
      });
    }

    // Download MP4 from Google Drive public download endpoint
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
      const refreshed = await refreshTikTokToken(account);
      if (refreshed) {
        accessToken = refreshed;
        initResp = await doInit(accessToken);
      }
    }
    const initJson = await initResp.json();
    if (!initResp.ok || (initJson.error && initJson.error.code && initJson.error.code !== 'ok')) {
      return res.status(502).json({
        error: initJson.error?.message || `TikTok upload init failed (HTTP ${initResp.status}).`,
        code: initJson.error?.code || 'init_failed',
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
    const updatedPosts = (existing.posts || []).map((p) =>
      p.id === postId ? { ...p, draftStatus: finalStatus, publishId } : p
    );
    await docRef.update({
      posts: updatedPosts,
      updatedAt: new Date().toISOString(),
    });

    return res.json({ ok: true, publishId, status: finalStatus });
  } catch (err) {
    console.error('Upload draft error:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Upload failed.' });
  }
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Creator Studio Board running at http://localhost:${port}`);
});
