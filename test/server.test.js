require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { startServer } = require('../server');

// Raw request so the Host header can be set freely.
function request(port, { method = 'GET', path = '/', host = `127.0.0.1:${port}`, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { Host: host, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('server: host check, token, static files and API', async (t) => {
  const handle = await startServer(0);
  t.after(() => handle.close());
  const port = new URL(handle.url).port;

  assert.strictEqual((await request(port, { host: 'evil.example' })).status, 403, 'foreign Host header is refused');

  const page = await request(port);
  assert.strictEqual(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  const token = /name="room-token" content="([0-9a-f]{48})"/.exec(page.body)?.[1];
  assert.ok(token, 'the page carries the per-run token');

  assert.strictEqual((await request(port, { path: '/app.js' })).headers['content-type'], 'text/javascript; charset=utf-8');
  for (const bad of ['/../server.js', '/%2e%2e/server.js', '/nope.js']) {
    assert.strictEqual((await request(port, { path: bad })).status, 404, bad);
  }

  assert.strictEqual((await request(port, { path: '/api/sessions' })).status, 401, 'no token');
  assert.strictEqual((await request(port, { path: '/api/sessions', headers: { 'x-room-token': 'x'.repeat(48) } })).status, 401, 'wrong token');
  const auth = { 'x-room-token': token, 'Content-Type': 'application/json' };
  const list = await request(port, { path: '/api/sessions', headers: auth });
  assert.strictEqual(list.status, 200);
  assert.ok(Array.isArray(JSON.parse(list.body).sessions));

  const prefs = await request(port, { method: 'POST', path: '/api/prefs', headers: auth, body: JSON.stringify({ weeklyStopPercent: 80 }) });
  assert.deepStrictEqual(JSON.parse(prefs.body), { ok: true });
  const badPrefs = await request(port, { method: 'POST', path: '/api/prefs', headers: auth, body: JSON.stringify({ weeklyStopPercent: 500 }) });
  assert.strictEqual(badPrefs.status, 400);
  assert.match(JSON.parse(badPrefs.body).error, /1 to 100/);
  assert.strictEqual((await request(port, { method: 'POST', path: '/api/start', headers: auth, body: '{not json' })).status, 400);
  assert.strictEqual((await request(port, { method: 'POST', path: '/api/nope', headers: auth, body: '{}' })).status, 404);
  assert.strictEqual((await request(port, { method: 'POST', path: '/api/prefs', headers: auth, body: 'x'.repeat(1024 * 1024 + 10) })).status, 400, 'oversized body');
});
