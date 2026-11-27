// Meeting Room: local web server.
// - `npm start` runs it standalone at http://127.0.0.1:4777 (open in a browser).
// - The desktop app (app.js) starts it on a free port and shows it in a window.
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
const PUBLIC = path.join(__dirname, 'public');
let ALLOWED_HOSTS = new Set(); // filled in once the port is known

const clients = new Set();
const broadcast = (event) => {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(data);
};
const room = new Room(broadcast);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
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
        reject(new Error('Request is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > limit) return;
      try { resolve(size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (err) { reject(err); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return send(res, 403, { error: 'Bad host' });
  const url = new URL(req.url, `http://${req.headers.host}`);

  // ---- static page ----
  if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(PUBLIC, path.normalize(file));
    if (!full.startsWith(PUBLIC) || !fs.existsSync(full)) return send(res, 404, 'Not found', 'text/plain');
    let body = fs.readFileSync(full, 'utf8');
    if (file === 'index.html') body = body.replace('__ROOM_TOKEN__', TOKEN);
    return send(res, 200, body, MIME[path.extname(full)] || 'text/plain');
  }

  // ---- API (token required) ----
  const token = req.headers['x-room-token'] || url.searchParams.get('token');
  if (token !== TOKEN) return send(res, 401, { error: 'Missing or wrong token. Reload the page.' });

  try {
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'snapshot', state: room.snapshot() })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clients.delete(res); clearInterval(ping); });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/sessions') {
      return send(res, 200, { sessions: Room.listSessions(), current: room.sessionFile ? path.basename(room.sessionFile) : null });
    }
    if (req.method === 'GET' && url.pathname === '/api/rawlog') {
      return send(res, 200, { text: Room.readRawLog(url.searchParams.get('path')) });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const canAttach = url.pathname === '/api/start' || url.pathname === '/api/say';
    const body = await readJson(req, canAttach ? 15 * 1024 * 1024 : 1e6);
    switch (url.pathname) {
      case '/api/start': await room.start(body); break;
      case '/api/say':
        room.say(body.text, body.images, body.to);
        if (room.config && room.status !== 'running') room.resume({ who: body.to });
        break;
      case '/api/continue': room.resume({ who: body.to }); break;
      case '/api/settings': room.updateSettings(body); break;
      case '/api/prefs': room.setPrefs(body); break;
      case '/api/phone-test':
        if (!(await room.testPhoneAlert())) throw new Error('ntfy.sh did not accept the alert. Check your internet connection.');
        break;
      case '/api/pause': room.pause(); break;
      case '/api/stop': room.stop(); break;
      case '/api/new': if (room.status === 'running') throw new Error('Stop the meeting first.'); room.reset(); broadcast({ type: 'snapshot', state: room.snapshot() }); break;
      case '/api/open': room.open(body.id); broadcast({ type: 'snapshot', state: room.snapshot() }); break;
      case '/api/delete':
        if (room.deleteSession(body.id)) broadcast({ type: 'snapshot', state: room.snapshot() });
        break;
      case '/api/check': return send(res, 200, await checkTools());
      default: return send(res, 404, { error: 'Unknown endpoint' });
    }
    send(res, 200, { ok: true });
  } catch (err) {
    send(res, 400, { error: err.message });
  }
});

// Is each CLI installed? (Sign-in problems show up when a turn runs.)
function checkTools() {
  const probe = (cmd) => new Promise((resolve) => {
    exec(`${cmd} --version`, { windowsHide: true, timeout: 20000 }, (err, stdout) => {
      resolve(err ? { ok: false } : { ok: true, version: stdout.trim().split('\n')[0] });
    });
  });
  return Promise.all([probe('claude'), probe('codex'), probe('git')]).then(([claude, codex, git]) => ({ claude, codex, git }));
}

// Start listening. port 0 = any free port. Resolves to { url, room, close }.
function startServer(port = 4777) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      const actual = server.address().port;
      ALLOWED_HOSTS = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
      resolve({
        url: `http://${HOST}:${actual}`,
        room,
        close: () => { room.stop(); for (const res of clients) res.end(); server.close(); },
      });
    });
  });
}

module.exports = { startServer };

if (require.main === module) {
  startServer(Number(process.env.PORT) || 4777).then(({ url }) => {
    console.log(`Meeting Room is open at ${url}`);
    console.log('Press Ctrl+C to close it.');
  }, (err) => {
    console.error(err.code === 'EADDRINUSE' ? 'Port 4777 is busy. Is the Meeting Room already open?' : err.message);
    process.exit(1);
  });
}
