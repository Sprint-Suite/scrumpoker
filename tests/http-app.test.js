const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const request = require('supertest');
const { createHttpApp } = require('../lib/httpApp');
const { makeErrorHandler } = require('../middleware/errorHandler');

const silent = { info() {}, warn() {}, error() {} };

function build({ createRoom = (_req, res) => res.status(201).json({ ok: true }), logger = silent } = {}) {
  return createHttpApp({
    publicDir: path.join(__dirname, '..', 'public'),
    createRoom,
    turnstileSiteKey: 'site-key-123',
    getRoomCount: () => 0,
    buildInfo: { version: 't', commit: 'c' },
    errorHandler: makeErrorHandler({ logger, nodeEnv: 'development' }),
  });
}

test('GET / serves the splash without a session', async () => {
  const res = await request(build()).get('/').redirects(0);
  assert.equal(res.status, 200);
  assert.match(res.text, /id="create-room-form"/);
});

test('GET /auth/launch redirects to /', async () => {
  const res = await request(build()).get('/auth/launch').redirects(0);
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/');
});

for (const p of ['/api/me', '/auth/logout', '/auth/whoami', '/auth-client/heartbeat.js']) {
  test(`GET ${p} is 404`, async () => {
    const res = await request(build()).get(p).redirects(0);
    assert.equal(res.status, 404);
  });
}

test('POST /api/heartbeat is 404', async () => {
  const res = await request(build()).post('/api/heartbeat');
  assert.equal(res.status, 404);
});

test('GET /api/config returns the site key', async () => {
  const res = await request(build()).get('/api/config');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { turnstileSiteKey: 'site-key-123' });
});

test('POST /api/rooms reaches createRoom with the parsed body', async () => {
  let seen;
  const app = build({ createRoom: (req, res) => { seen = req.body; res.status(201).json({ ok: true }); } });
  const res = await request(app).post('/api/rooms').send({ roomName: 'Sprint 1' });
  assert.equal(res.status, 201);
  assert.deepEqual(seen, { roomName: 'Sprint 1' });
});

function capturingLogger() {
  const lines = [];
  const log = (...args) => lines.push(JSON.stringify(args, (_k, v) => (v instanceof Error ? { ...v, message: v.message } : v)));
  return { lines, logger: { info: log, warn: log, error: log } };
}

test('POST /api/rooms with malformed JSON is a clean 400 that never echoes the body', async () => {
  const { lines, logger } = capturingLogger();
  const res = await request(build({ logger }))
    .post('/api/rooms').set('Content-Type', 'application/json').send('{"roomName":"SECRETBODY"');
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: 'invalid_request' });
  assert.doesNotMatch(lines.join('\n'), /SECRETBODY/);
});

test('POST /api/rooms with an oversized body is a clean 413', async () => {
  const { lines, logger } = capturingLogger();
  const big = JSON.stringify({ roomName: 'SECRETBODY'.repeat(1000) });
  const res = await request(build({ logger }))
    .post('/api/rooms').set('Content-Type', 'application/json').send(big);
  assert.equal(res.status, 413);
  assert.deepEqual(res.body, { error: 'payload_too_large' });
  assert.doesNotMatch(lines.join('\n'), /SECRETBODY/);
});

test('removed admin route returns 404', async () => {
  const res = await request(build()).get('/api/admin/keys');
  assert.equal(res.status, 404);
});

test('/health returns ok', async () => {
  const res = await request(build()).get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

for (const p of ['/license', '/licence', '/license.html']) {
  test(`${p} permanently redirects to the Hub licence`, async () => {
    const res = await request(build()).get(p).redirects(0);
    assert.equal(res.status, 301);
    assert.equal(res.headers.location, 'https://sprintsuite.uk/license');
  });
}

test('GET /favicon.ico serves the icon', async () => {
  const res = await request(build()).get('/favicon.ico');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /icon/);
});
