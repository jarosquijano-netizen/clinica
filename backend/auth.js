const { createHash, randomBytes, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(scryptCallback);

let pool = null;
const attempts = new Map();
const SESSION_DAYS = 30;
const MAX_JSON_BYTES = 1024 * 1024;

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function initDatabase() {
  if (!process.env.DATABASE_URL) return false;
  const { Pool } = require('pg');
  const nextPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'require' ? { rejectUnauthorized: true } : false,
    max: Number(process.env.PG_POOL_MAX) || 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
  await nextPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS learner_data (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await nextPool.query('DELETE FROM sessions WHERE expires_at < NOW()');
  pool = nextPool;
  return true;
}

function getPool() { return pool; }
function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders });
  res.end(JSON.stringify(data));
}

async function readJson(req, maxBytes = 16000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Please send valid JSON.'), { status: 400 }); }
}

function cookieValue(req, key) {
  const line = req.headers.cookie || '';
  for (const item of line.split(';')) {
    const [name, ...rest] = item.trim().split('=');
    if (name === key) {
      try { return decodeURIComponent(rest.join('=')); } catch { return ''; }
    }
  }
  return '';
}

function cookieHeader(token, req, maxAge) {
  const secure = process.env.NODE_ENV === 'production' || req.headers['x-forwarded-proto'] === 'https';
  return `clinica_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function rateLimit(req, res, bucket, limit = 8) {
  const now = Date.now();
  const key = `${bucket}:${req.socket.remoteAddress || 'unknown'}`;
  const recent = (attempts.get(key) || []).filter(time => now - time < 15 * 60 * 1000);
  if (recent.length >= limit) {
    sendJson(res, 429, { error: 'Too many attempts. Please wait a few minutes and try again.' }, { 'Retry-After': '900' });
    return true;
  }
  recent.push(now);
  attempts.set(key, recent);
  return false;
}

function sameOrigin(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    if (new URL(origin).host === req.headers.host) return true;
  } catch {}
  sendJson(res, 403, { error: 'Request origin was not allowed.' });
  return false;
}

function publicUser(row) {
  return { id: row.id, name: row.name, email: row.email, createdAt: row.created_at };
}

async function currentUser(req) {
  const token = cookieValue(req, 'clinica_session');
  if (!pool || !token || token.length > 200) return null;
  const result = await pool.query(`SELECT u.id, u.name, u.email, u.created_at
    FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at > NOW()`, [digest(token)]);
  return result.rows[0] || null;
}

async function createSession(userId, req, res) {
  const token = randomBytes(32).toString('base64url');
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  await pool.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+($3 * INTERVAL \'1 day\'))', [digest(token), userId, SESSION_DAYS]);
  res.setHeader('Set-Cookie', cookieHeader(token, req, maxAge));
}

async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  const hash = await scrypt(password, salt, 64);
  return `scrypt:${salt}:${Buffer.from(hash).toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const [algorithm, salt, value] = String(stored).split(':');
  if (algorithm !== 'scrypt' || !salt || !value) return false;
  const actual = Buffer.from(await scrypt(password, salt, 64));
  const expected = Buffer.from(value, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function validEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254; }

async function sendResetEmail(email, token) {
  if (!process.env.RESEND_API_KEY || !process.env.AUTH_FROM_EMAIL || !process.env.PUBLIC_APP_URL) return false;
  const link = `${process.env.PUBLIC_APP_URL.replace(/\/$/, '')}/reset-password.html?token=${encodeURIComponent(token)}`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.AUTH_FROM_EMAIL, to: [email], subject: 'Reset your Clinica password', html: `<p>Use this link to choose a new password. It expires in 30 minutes.</p><p><a href="${link}">Reset password</a></p><p>If you did not request this, you can ignore this message.</p>` })
  });
  return response.ok;
}

async function handleAuthApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  const isMutation = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE';
  if (!route.startsWith('GET /api/auth/') && !route.startsWith('POST /api/auth/') && !route.startsWith('GET /api/learner-data') && !route.startsWith('PUT /api/learner-data') && route !== 'GET /api/health') return false;
  if (route === 'GET /api/health') {
    return sendJson(res, pool ? 200 : 503, { status: pool ? 'ok' : 'database_unavailable', database: Boolean(pool) }), true;
  }
  if (route === 'GET /api/auth/config') {
    return sendJson(res, 200, { registrationEnabled: process.env.REGISTRATION_ENABLED === 'true' && Boolean(process.env.PILOT_ACCOUNT_EMAIL) }), true;
  }
  if (!pool) return sendJson(res, 503, { error: 'The account service is not configured. Add a PostgreSQL DATABASE_URL.' }), true;
  if (isMutation && !sameOrigin(req, res)) return true;

  if (route === 'POST /api/auth/register') {
    const pilotEmail = String(process.env.PILOT_ACCOUNT_EMAIL || '').trim().toLowerCase();
    if (process.env.REGISTRATION_ENABLED !== 'true' || !pilotEmail) return sendJson(res, 403, { error: 'Account creation is closed for this pilot. Please contact the workspace administrator.' }), true;
    if (rateLimit(req, res, 'register', 5)) return true;
    const body = await readJson(req);
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (email !== pilotEmail) return sendJson(res, 403, { error: 'This pilot account is not enabled for that email address.' }), true;
    if (name.length < 2 || name.length > 100) return sendJson(res, 400, { error: 'Enter your full name.' }), true;
    if (!validEmail(email)) return sendJson(res, 400, { error: 'Enter a valid email address.' }), true;
    if (password.length < 10 || password.length > 256) return sendJson(res, 400, { error: 'Use a password with at least 10 characters.' }), true;
    try {
      const userId = require('node:crypto').randomUUID();
      const hash = await passwordHash(password);
      const created = await pool.query('INSERT INTO users(id,name,email,password_hash) VALUES($1,$2,$3,$4) RETURNING id,name,email,created_at', [userId, name, email, hash]);
      await pool.query("INSERT INTO learner_data(user_id,data) VALUES($1,'{}'::jsonb)", [userId]);
      await createSession(userId, req, res);
      return sendJson(res, 201, { user: publicUser(created.rows[0]) }), true;
    } catch (error) {
      if (error.code === '23505') return sendJson(res, 409, { error: 'An account with that email already exists. Try signing in.' }), true;
      throw error;
    }
  }

  if (route === 'POST /api/auth/login') {
    if (rateLimit(req, res, 'login', 10)) return true;
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!validEmail(email) || password.length > 256) return sendJson(res, 400, { error: 'Enter your email and password.' }), true;
    const found = await pool.query('SELECT id,name,email,password_hash,created_at FROM users WHERE email=$1', [email]);
    const user = found.rows[0];
    const matches = user ? await passwordMatches(password, user.password_hash) : await passwordHash(password || 'invalid-password');
    if (!user || !matches) return sendJson(res, 401, { error: 'Email or password is incorrect.' }), true;
    await createSession(user.id, req, res);
    return sendJson(res, 200, { user: publicUser(user) }), true;
  }

  if (route === 'POST /api/auth/logout') {
    const token = cookieValue(req, 'clinica_session');
    if (token) await pool.query('DELETE FROM sessions WHERE token_hash=$1', [digest(token)]);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', req, 0) }), true;
  }

  if (route === 'GET /api/auth/me') {
    const user = await currentUser(req);
    return user ? sendJson(res, 200, { user: publicUser(user) }) : sendJson(res, 401, { error: 'Please sign in.' }), true;
  }

  if (route === 'POST /api/auth/forgot-password') {
    if (rateLimit(req, res, 'forgot', 5)) return true;
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!validEmail(email)) return sendJson(res, 200, { ok: true, message: 'If an account exists, a reset link will be sent.' }), true;
    if (!process.env.RESEND_API_KEY || !process.env.AUTH_FROM_EMAIL || !process.env.PUBLIC_APP_URL) return sendJson(res, 503, { error: 'Password reset email is not configured. Ask the workspace administrator for help.' }), true;
    const found = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
    if (found.rows[0]) {
      const token = randomBytes(32).toString('base64url');
      await pool.query('INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL \'30 minutes\')', [digest(token), found.rows[0].id]);
      let sent = false;
      try { sent = await sendResetEmail(email, token); } catch {}
      if (!sent) {
        await pool.query('DELETE FROM password_resets WHERE token_hash=$1', [digest(token)]);
        return sendJson(res, 503, { error: 'The reset email could not be sent. Please try again later.' }), true;
      }
    }
    return sendJson(res, 200, { ok: true, message: 'If an account exists, a reset link will be sent.' }), true;
  }

  if (route === 'POST /api/auth/reset-password') {
    if (rateLimit(req, res, 'reset', 8)) return true;
    const body = await readJson(req);
    const token = String(body.token || '');
    const password = String(body.password || '');
    if (password.length < 10 || password.length > 256) return sendJson(res, 400, { error: 'Use a password with at least 10 characters.' }), true;
    const found = await pool.query('SELECT user_id FROM password_resets WHERE token_hash=$1 AND used_at IS NULL AND expires_at>NOW()', [digest(token)]);
    if (!found.rows[0]) return sendJson(res, 400, { error: 'This reset link is invalid or has expired.' }), true;
    const hash = await passwordHash(password);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE users SET password_hash=$1,updated_at=NOW() WHERE id=$2', [hash, found.rows[0].user_id]);
      await client.query('UPDATE password_resets SET used_at=NOW() WHERE token_hash=$1', [digest(token)]);
      await client.query('DELETE FROM sessions WHERE user_id=$1', [found.rows[0].user_id]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    return sendJson(res, 200, { ok: true }), true;
  }

  if (route === 'GET /api/learner-data') {
    const user = await currentUser(req);
    if (!user) return sendJson(res, 401, { error: 'Please sign in.' }), true;
    const result = await pool.query('SELECT data,updated_at FROM learner_data WHERE user_id=$1', [user.id]);
    return sendJson(res, 200, { data: result.rows[0]?.data || {}, updatedAt: result.rows[0]?.updated_at || null }), true;
  }

  if (route === 'PUT /api/learner-data') {
    const user = await currentUser(req);
    if (!user) return sendJson(res, 401, { error: 'Please sign in.' }), true;
    const body = await readJson(req, MAX_JSON_BYTES);
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) return sendJson(res, 400, { error: 'Learner data must be an object.' }), true;
    await pool.query('INSERT INTO learner_data(user_id,data,updated_at) VALUES($1,$2::jsonb,NOW()) ON CONFLICT(user_id) DO UPDATE SET data=EXCLUDED.data,updated_at=NOW()', [user.id, JSON.stringify(body.data)]);
    return sendJson(res, 200, { ok: true }), true;
  }

  return false;
}

module.exports = { initDatabase, getPool, currentUser, handleAuthApi };

