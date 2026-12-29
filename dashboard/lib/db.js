import pg from 'pg';

const { Pool } = pg;

let pool = null;
let schemaInitPromise = null;
let configuredOwnerEmail = '';

function createPool() {
  const connectionString = (process.env.DATABASE_URL || '').trim();
  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured on the server.');
  }
  const isLocal = /localhost|127\.0\.0\.1/.test(connectionString);
  return new Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });
}

export function getPool() {
  if (!pool) {
    pool = createPool();
    pool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err.message);
    });
  }
  return pool;
}

export function configureDefaultOwner(email) {
  configuredOwnerEmail = String(email || '').trim().toLowerCase();
}

export async function ensureSchema(defaultOwnerEmail = '') {
  if (defaultOwnerEmail) configureDefaultOwner(defaultOwnerEmail);
  if (schemaInitPromise) return schemaInitPromise;
  schemaInitPromise = (async () => {
    const p = getPool();
    await p.query(`
      CREATE TABLE IF NOT EXISTS allowed_users (
        email TEXT PRIMARY KEY,
        role TEXT NOT NULL DEFAULT 'viewer',
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS app_internal (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS tiktok_accounts (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS products (
        doc_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_products_owner_id ON products (owner_id);

      CREATE TABLE IF NOT EXISTS saved_scenes (
        scene_id TEXT PRIMARY KEY,
        owner_email TEXT NOT NULL,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_saved_scenes_owner ON saved_scenes (owner_email, created_at DESC);

      CREATE TABLE IF NOT EXISTS storyboard_jobs (
        job_id TEXT PRIMARY KEY,
        owner_email TEXT NOT NULL,
        product_slug TEXT NOT NULL DEFAULT 'custom',
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_storyboard_jobs_owner ON storyboard_jobs (owner_email, updated_at DESC);
    `);

    const seedEmail = configuredOwnerEmail || String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
    if (seedEmail) {
      const countRes = await p.query('SELECT COUNT(*)::int AS cnt FROM allowed_users');
      if ((countRes.rows[0]?.cnt || 0) === 0) {
        await p.query(
          `INSERT INTO allowed_users (email, role, enabled)
           VALUES ($1, 'owner', TRUE)
           ON CONFLICT (email) DO NOTHING`,
          [seedEmail]
        );
      }
    }
  })().catch((err) => {
    schemaInitPromise = null;
    throw err;
  });
  return schemaInitPromise;
}

export async function query(text, params) {
  await ensureSchema();
  return getPool().query(text, params);
}

// ---- Allowed Users ----
export async function getAllowedUser(email) {
  const res = await query(
    'SELECT email, role, enabled FROM allowed_users WHERE email = $1 LIMIT 1',
    [email]
  );
  return res.rows[0] || null;
}

export async function upsertAllowedUser(email, role = 'viewer', enabled = true) {
  const norm = String(email || '').trim().toLowerCase();
  await query(
    `INSERT INTO allowed_users (email, role, enabled)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, enabled = EXCLUDED.enabled`,
    [norm, String(role || 'viewer').toLowerCase(), Boolean(enabled)]
  );
}

// ---- App Internal KV ----
export async function getInternalValue(key) {
  const res = await query('SELECT value FROM app_internal WHERE key = $1 LIMIT 1', [key]);
  return res.rows[0]?.value || null;
}

export async function setInternalValue(key, value) {
  await query(
    `INSERT INTO app_internal (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
}

// ---- TikTok Accounts ----
export async function getTikTokAccountDoc(id) {
  const res = await query('SELECT data FROM tiktok_accounts WHERE id = $1 LIMIT 1', [String(id)]);
  return res.rows[0]?.data || null;
}

export async function listTikTokAccountDocs() {
  const res = await query('SELECT id, data FROM tiktok_accounts');
  return res.rows.map((r) => ({ id: r.id, data: r.data || {} }));
}

export async function upsertTikTokAccountDoc(id, patch) {
  const existing = (await getTikTokAccountDoc(id)) || {};
  const merged = { ...existing, ...patch };
  await query(
    `INSERT INTO tiktok_accounts (id, data, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
    [String(id), JSON.stringify(merged)]
  );
  return merged;
}

// ---- Board Products ----
export async function listProductsByOwner(ownerId) {
  const res = await query(
    'SELECT doc_id, owner_id, slug, data FROM products WHERE owner_id = $1',
    [String(ownerId)]
  );
  return res.rows.map((r) => ({
    ...(r.data || {}),
    ownerId: r.owner_id,
    slug: r.slug,
    _docId: r.doc_id,
  }));
}

export async function getProductByDocId(docId) {
  const res = await query(
    'SELECT doc_id, owner_id, slug, data FROM products WHERE doc_id = $1 LIMIT 1',
    [String(docId)]
  );
  if (!res.rows[0]) return null;
  const r = res.rows[0];
  return {
    ...(r.data || {}),
    ownerId: r.owner_id,
    slug: r.slug,
    _docId: r.doc_id,
  };
}

export async function upsertProductDoc(docId, ownerId, slug, dataObj) {
  const clean = { ...dataObj };
  delete clean._docId;
  clean.ownerId = ownerId;
  clean.slug = slug;
  clean.updatedAt = clean.updatedAt || new Date().toISOString();
  await query(
    `INSERT INTO products (doc_id, owner_id, slug, data, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, NOW())
     ON CONFLICT (doc_id) DO UPDATE SET
       owner_id = EXCLUDED.owner_id,
       slug = EXCLUDED.slug,
       data = EXCLUDED.data,
       updated_at = NOW()`,
    [String(docId), String(ownerId), String(slug), JSON.stringify(clean)]
  );
  return { ...clean, _docId: String(docId) };
}

export async function patchProductDoc(docId, patch) {
  const existing = await getProductByDocId(docId);
  if (!existing) return null;
  const merged = { ...existing, ...patch, updatedAt: new Date().toISOString() };
  return upsertProductDoc(docId, existing.ownerId, existing.slug, merged);
}

// ---- Saved Scenes ----
export async function listSavedScenesByOwner(ownerEmail, limit = 30) {
  const res = await query(
    `SELECT scene_id, data FROM saved_scenes
     WHERE owner_email = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [ownerEmail, limit]
  );
  return res.rows.map((r) => ({ ...(r.data || {}), sceneId: r.scene_id }));
}

export async function getSavedScene(sceneId) {
  const res = await query(
    'SELECT scene_id, data FROM saved_scenes WHERE scene_id = $1 LIMIT 1',
    [sceneId]
  );
  if (!res.rows[0]) return null;
  return { ...(res.rows[0].data || {}), sceneId: res.rows[0].scene_id };
}

export async function upsertSavedScene(sceneId, ownerEmail, dataObj) {
  const createdAt = dataObj.createdAt || new Date().toISOString();
  await query(
    `INSERT INTO saved_scenes (scene_id, owner_email, data, created_at)
     VALUES ($1, $2, $3::jsonb, $4::timestamptz)
     ON CONFLICT (scene_id) DO UPDATE SET
       owner_email = EXCLUDED.owner_email,
       data = EXCLUDED.data`,
    [sceneId, ownerEmail, JSON.stringify(dataObj), createdAt]
  );
  return dataObj;
}

export async function deleteSavedScene(sceneId) {
  await query('DELETE FROM saved_scenes WHERE scene_id = $1', [sceneId]);
}

// ---- Storyboard Jobs ----
export async function listStoryboardJobsByOwner(ownerEmail, productSlug = '', limit = 30) {
  const params = [ownerEmail];
  let sql = `SELECT job_id, data FROM storyboard_jobs WHERE owner_email = $1`;
  if (productSlug) {
    params.push(productSlug);
    sql += ` AND product_slug = $2`;
  }
  params.push(limit);
  sql += ` ORDER BY updated_at DESC LIMIT $${params.length}`;
  const res = await query(sql, params);
  return res.rows.map((r) => ({ ...(r.data || {}), jobId: r.job_id }));
}

export async function getStoryboardJob(jobId) {
  const res = await query(
    'SELECT job_id, data FROM storyboard_jobs WHERE job_id = $1 LIMIT 1',
    [jobId]
  );
  if (!res.rows[0]) return null;
  return { ...(res.rows[0].data || {}), jobId: res.rows[0].job_id };
}

export async function upsertStoryboardJob(jobId, dataObj) {
  const ownerEmail = String(dataObj.ownerEmail || '');
  const productSlug = String(dataObj.productSlug || 'custom');
  const createdAt = dataObj.createdAt || new Date().toISOString();
  const updatedAt = dataObj.updatedAt || createdAt;
  await query(
    `INSERT INTO storyboard_jobs (job_id, owner_email, product_slug, data, created_at, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz, $6::timestamptz)
     ON CONFLICT (job_id) DO UPDATE SET
       owner_email = EXCLUDED.owner_email,
       product_slug = EXCLUDED.product_slug,
       data = EXCLUDED.data,
       updated_at = EXCLUDED.updated_at`,
    [jobId, ownerEmail, productSlug, JSON.stringify(dataObj), createdAt, updatedAt]
  );
  return dataObj;
}

export async function patchStoryboardJob(jobId, patch) {
  const existing = await getStoryboardJob(jobId);
  if (!existing) return null;
  const merged = { ...existing, ...patch };
  return upsertStoryboardJob(jobId, merged);
}

export async function deleteStoryboardJob(jobId) {
  await query('DELETE FROM storyboard_jobs WHERE job_id = $1', [jobId]);
}
