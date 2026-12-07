// Meeting Room: local web server.
// - `npm start` runs it standalone at http://127.0.0.1:4777 (open in a browser).
// - The desktop app (desktop.js) starts it on a free port and shows it in a window.
//
// Security: listens on 127.0.0.1 only; every API call must carry a random
// per-run token (injected into the page) and a matching Host header, so other
// websites can't start agents or read the conversation.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');
const { Room } = require('./lib/room');

const HOST = '127.0.0.1';
const TOKEN = crypto.randomBytes(24).toString('hex');
const TOKEN_BUFFER = Buffer.from(TOKEN);
const PUBLIC = path.join(__dirname, 'public');
const ATTACH_LIMIT = 15 * 1024 * 1024; // requests that may carry images
const BODY_LIMIT = 1024 * 1024;        // everything else
let allowedHosts = new Set(); // filled in once the port is known

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
// The page loads nothing from other sites; images come from pasted data/blob URLs.
const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// ---- live event stream ----------------------------------------------------------

const clients = new Set();
function broadcast(event) {
  if (!clients.size) return;
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(data);
}
const room = new Room(broadcast);

// ---- helpers ------------------------------------------------------------------

function send(res, status, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('error', reject);
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        req.removeAllListeners('data');
        req.resume(); // drain the rest so the 400 reply can be read
        reject(new Error('Request is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > limit) return;
      try { resolve(size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('The request body is not valid JSON.')); }
    });
  });
}

function tokenOk(token) {
  const given = Buffer.from(String(token || ''));
  return given.length === TOKEN_BUFFER.length && crypto.timingSafeEqual(given, TOKEN_BUFFER);
}

// Files in public/ are read on every request (not cached), so View → Reload
// picks up UI edits without restarting the app.
async function serveStatic(res, pathname) {
  const file = path.resolve(PUBLIC, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Not found', 'text/plain');
  const type = MIME[path.extname(file)];
  let body;
  try { body = await fs.promises.readFile(file); } catch { return send(res, 404, 'Not found', 'text/plain'); }
  if (path.basename(file) === 'index.html') {
    return send(res, 200, body.toString('utf8').replace('__ROOM_TOKEN__', TOKEN), type, PAGE_HEADERS);
  }
  return send(res, 200, body, type || 'application/octet-stream');
}

function openEventStream(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write(`data: ${JSON.stringify({ type: 'snapshot', state: room.snapshot() })}\n\n`);
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  const done = () => { clients.delete(res); clearInterval(ping); };
  req.on('close', done);
  res.on('error', done);
}

const sendSnapshot = () => broadcast({ type: 'snapshot', state: room.snapshot() });

// Is each CLI installed? (Sign-in problems show up when a turn runs.)
function checkTools() {
  const probe = (cmd) => new Promise((resolve) => {
    // Through the shell: npm installs the CLIs as .cmd shims on Windows. The command is fixed text.
    exec(`${cmd} --version`, { windowsHide: true, timeout: 20000 }, (err, stdout) => {
      resolve(err ? { ok: false } : { ok: true, version: stdout.trim().split('\n')[0] });
    });
  });
  return Promise.all(['claude', 'codex', 'git'].map(probe)).then(([claude, codex, git]) => ({ claude, codex, git }));
}

// ---- API ----------------------------------------------------------------------
// Each handler gets the parsed body and returns a JSON result (default { ok: true }).

const GET_ROUTES = {
  '/api/sessions': () => ({ sessions: Room.listSessions(), current: room.sessionFile ? path.basename(room.sessionFile) : null }),
  '/api/rawlog': (_body, url) => ({ text: Room.readRawLog(url.searchParams.get('path')) }),
};

const POST_ROUTES = {
  '/api/start': (body) => room.start(body),
  '/api/say': (body) => {
    room.say(body.text, body.images, body.to);
    if (room.config && room.status !== 'running') room.resume({ who: body.to });
  },
  '/api/continue': (body) => room.resume({ who: body.to }),
  '/api/settings': (body) => room.updateSettings(body),
  '/api/prefs': (body) => room.setPrefs(body),
  '/api/phone-test': async () => {
    if (!(await room.testPhoneAlert())) throw new Error('ntfy.sh did not accept the alert. Check your internet connection.');
  },
  '/api/pause': () => room.pause(),
  '/api/stop': () => room.stop(),
  '/api/new': () => {
    if (room.status === 'running') throw new Error('Stop the meeting first.');
    room.reset();
    sendSnapshot();
  },
  '/api/open': (body) => { room.open(body.id); sendSnapshot(); },
  '/api/delete': (body) => { if (room.deleteSession(body.id)) sendSnapshot(); },
  '/api/check': () => checkTools(),
};
const ATTACHING = new Set(['/api/start', '/api/say']);

async function handle(req, res) {
  if (!allowedHosts.has(req.headers.host)) return send(res, 403, { error: 'Bad host' });
  const url = new URL(req.url, `http://${req.headers.host}`);
  const { pathname } = url;

  if (req.method === 'GET' && !pathname.startsWith('/api/')) return serveStatic(res, pathname);

  if (!tokenOk(req.headers['x-room-token'] || url.searchParams.get('token'))) {
    return send(res, 401, { error: 'Missing or wrong token. Reload the page.' });
  }
  try {
    if (req.method === 'GET') {
      if (pathname === '/api/events') return openEventStream(req, res);
      const route = GET_ROUTES[pathname];
      return route ? send(res, 200, await route({}, url)) : send(res, 404, { error: 'Unknown endpoint' });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const route = POST_ROUTES[pathname];
    if (!route) return send(res, 404, { error: 'Unknown endpoint' });
    const body = await readJson(req, ATTACHING.has(pathname) ? ATTACH_LIMIT : BODY_LIMIT);
    const result = await route(body && typeof body === 'object' ? body : {}, url);
    return send(res, 200, result === undefined ? { ok: true } : result);
  } catch (err) {
    return send(res, 400, { error: err.message });
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => { if (!res.headersSent) send(res, 500, { error: err.message }); });
});

// Start listening. port 0 = any free port. Resolves to { url, room, close }.
function startServer(port = 4777) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      const actual = server.address().port;
      allowedHosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
      resolve({
        url: `http://${HOST}:${actual}`,
        room,
        close: () => {
          room.close(); // stops a running turn and writes anything pending
          for (const res of clients) res.end();
          server.close();
        },
      });
    });
  });
}

module.exports = { startServer };

if (require.main === module) {
  const port = Number(process.env.PORT) || 4777;
  startServer(port).then(({ url, close }) => {
    console.log(`Meeting Room is open at ${url}`);
    console.log('Press Ctrl+C to close it.');
    const quit = () => { close(); process.exit(0); };
    process.on('SIGINT', quit);
    process.on('SIGTERM', quit);
  }, (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is busy. Is the Meeting Room already open?` : err.message);
    process.exit(1);
  });
}
