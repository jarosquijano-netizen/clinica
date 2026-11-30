const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { initDatabase, getPool, currentUser, handleAuthApi } = require('./backend/auth');

// Load a local .env file for development; Railway injects its variables directly.
if (process.env.NODE_ENV !== 'production') {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || match[1] in process.env) continue;
      let value = match[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      process.env[match[1]] = value;
    }
  }
}

const port = Number(process.env.PORT) || 3000;
const assessorPort = Number(process.env.PRONUNCIADA_PORT) || 8765;
const root = fs.existsSync(path.join(__dirname, 'dist')) ? path.join(__dirname, 'dist') : __dirname;
const maxRequestBytes = 12 * 1024 * 1024;
const assessmentEnabled = process.env.PRONUNCIATION_ENABLED === 'true';
const assessmentOrigin = process.env.PRONUNCIATION_SERVICE_URL || `http://127.0.0.1:${assessorPort}`;
let assessorProcess;

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp'
};

if (assessmentEnabled && !process.env.PRONUNCIATION_SERVICE_URL) {
  assessorProcess = spawn('pronunciada', [
    'serve', '--host', '127.0.0.1', '--port', String(assessorPort),
    '--threads', process.env.PRONUNCIADA_THREADS || '2'
  ], { stdio: 'inherit' });
  assessorProcess.on('error', error => {
    console.error(`Could not start the pronunciation service: ${error.message}`);
  });
  assessorProcess.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) console.error(`Pronunciation service exited with code ${code}.`);
    if (signal) console.error(`Pronunciation service stopped (${signal}).`);
  });
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(value));
}

async function readLimitedBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxRequestBytes) throw new Error('REQUEST_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function proxyAssessment(request, response) {
  if (!assessmentEnabled && !process.env.PRONUNCIATION_SERVICE_URL) {
    sendJson(response, 503, { error: 'Pronunciation assessment is not enabled on this server.' });
    return;
  }

  let body;
  try {
    body = await readLimitedBody(request);
  } catch (error) {
    sendJson(response, error.message === 'REQUEST_TOO_LARGE' ? 413 : 400, {
      error: error.message === 'REQUEST_TOO_LARGE' ? 'Recording is too large. Please record a shorter response.' : 'Could not read the recording.'
    });
    return;
  }

  try {
    const upstream = await fetch(`${assessmentOrigin}/v1/score?lang=en&coach=1`, {
      method: 'POST',
      headers: { 'Content-Type': request.headers['content-type'] || 'application/octet-stream' },
      body
    });
    const result = Buffer.from(await upstream.arrayBuffer());
    response.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(result);
  } catch {
    sendJson(response, 503, { error: 'The pronunciation model is starting or is unavailable. Please try again shortly.' });
  }
}

const server = http.createServer(async (request, response) => {
  let requestUrl;
  try {
    requestUrl = new URL(request.url, 'http://localhost');
  } catch {
    sendJson(response, 400, { error: 'Invalid request.' });
    return;
  }

  if (requestUrl.pathname === '/api/avatar/config') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Method not allowed.' });
      return;
    }
    const agentId = process.env.D_ID_AGENT_ID || '';
    const clientKey = process.env.D_ID_CLIENT_KEY || '';
    sendJson(response, 200, { enabled: Boolean(agentId && clientKey), agentId: agentId || null, clientKey: clientKey || null });
    return;
  }

  try {
    if (await handleAuthApi(request, response, requestUrl)) return;
  } catch (error) {
    console.error('Account request failed:', error.message);
    if (!response.headersSent) sendJson(response, error.status || 500, { error: error.status ? error.message : 'The account request could not be completed.' });
    else response.end();
    return;
  }

  if (requestUrl.pathname === '/api/pronunciation-assess' && request.method === 'POST') {
    await proxyAssessment(request, response);
    return;
  }

  if (requestUrl.pathname === '/api/pronunciation-health' && request.method === 'GET') {
    if (!assessmentEnabled && !process.env.PRONUNCIATION_SERVICE_URL) {
      sendJson(response, 503, { ready: false, error: 'Pronunciation assessment is not enabled.' });
      return;
    }
    try {
      const health = await fetch(`${assessmentOrigin}/healthz`);
      response.writeHead(health.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(await health.text());
    } catch {
      sendJson(response, 503, { ready: false, error: 'The pronunciation model is unavailable.' });
    }
    return;
  }

  if (requestUrl.pathname.startsWith('/api/')) {
    sendJson(response, 404, { error: 'API route not found.' });
    return;
  }

  if (requestUrl.pathname === '/' || requestUrl.pathname === '/index.html') {
    let user = null;
    try { user = await currentUser(request); } catch (error) { console.error('Session lookup failed:', error.message); }
    if (!user) {
      response.writeHead(302, { Location: '/login.html', 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
  }

  if (requestUrl.pathname === '/login.html') {
    try {
      if (await currentUser(request)) {
        response.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
    } catch {}
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed.' });
    return;
  }

  let relativePath;
  try {
    relativePath = requestUrl.pathname === '/' ? 'index.html' : decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '');
  } catch {
    response.writeHead(400);
    response.end('Invalid path');
    return;
  }
  const filePath = path.resolve(root, relativePath);
  if (!filePath.startsWith(root + path.sep) && filePath !== path.join(root, 'index.html')) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }
  const firstSegment = relativePath.split(/[\\/]/)[0];
  if (firstSegment.startsWith('.') || ['backend', 'node_modules'].includes(firstSegment) || /^(server\.js|package(?:-lock)?\.json|Dockerfile|README\.md|railway\.toml)$/i.test(relativePath)) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(error.code === 'ENOENT' ? 'Not found' : 'Server error');
      return;
    }
    response.writeHead(200, {
      'Content-Type': types[path.extname(filePath)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cache-Control': requestUrl.pathname.endsWith('.html') ? 'no-store' : 'public, max-age=3600'
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  });
});

initDatabase().then(ready => {
  if (!ready) console.warn('DATABASE_URL is not set; account and sync APIs are disabled.');
  server.listen(port, '0.0.0.0', () => {
  console.log(`Clinica is listening on port ${port}`);
  if (assessmentEnabled) console.log(`Pronunciation assessment proxy is enabled on loopback port ${assessorPort}`);
  });
}).catch(error => {
  console.error(`Database initialization failed: ${error.message}`);
  if (process.env.NODE_ENV === 'production') process.exit(1);
  console.warn('Starting the login page without account APIs until DATABASE_URL is configured.');
  server.listen(port, '0.0.0.0', () => console.log(`Clinica is listening on port ${port} (database unavailable)`));
});

function shutdown() {
  server.close();
  assessorProcess?.kill('SIGTERM');
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
