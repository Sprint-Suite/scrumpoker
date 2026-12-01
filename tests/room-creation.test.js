const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { createRoomHandler } = require('../lib/roomCreation');

const OK = async () => ({ ok: true });
const body = { roomName: 'Sprint 42', turnstileToken: 'tok' };

function build(opts = {}) {
  const rooms = new Map();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '8kb' }));
  app.post('/api/rooms', createRoomHandler({ rooms, verify: OK, ...opts }));
  return { app, rooms };
}

const post = (app, ip, payload = body) =>
  request(app).post('/api/rooms').set('X-Forwarded-For', ip).send(payload);

test('creates a room and returns shareToken and hostKey', async () => {
  const { app, rooms } = build();
  const res = await post(app, '1.1.1.1');
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body).sort(), ['hostKey', 'shareToken']);
  assert.equal(rooms.size, 1);
  const [[roomKey, room]] = [...rooms];
  assert.equal(room.displayName, 'Sprint 42');
  assert.equal(room.shareToken, res.body.shareToken);
  assert.equal(room.hostKey, res.body.hostKey);
  assert.ok(!JSON.stringify(res.body).includes(roomKey));
});

test('invalid body -> 400 and no verify call', async () => {
  let calls = 0;
  const { app } = build({ verify: async () => { calls++; return { ok: true }; } });
  for (const bad of [{ roomName: 'x' }, { roomName: '  ', turnstileToken: 't' }, { roomName: 'x', turnstileToken: '' }]) {
    const res = await post(app, '1.1.1.1', bad);
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'invalid_request' });
  }
  assert.equal(calls, 0);
});

test('11th attempt from one IP within an hour -> 429 without verify', async () => {
  let calls = 0;
  const { app } = build({ verify: async () => { calls++; return { ok: true }; } });
  for (let i = 0; i < 10; i++) assert.equal((await post(app, '2.2.2.2')).status, 201);
  const res = await post(app, '2.2.2.2');
  assert.equal(res.status, 429);
  assert.deepEqual(res.body, { error: 'rate_limited' });
  assert.equal(calls, 10);
  assert.equal((await post(app, '3.3.3.3')).status, 201);
});

test('attempts older than an hour stop counting', async () => {
  let t = 1_000_000;
  const { app } = build({ now: () => t });
  for (let i = 0; i < 10; i++) await post(app, '4.4.4.4');
  assert.equal((await post(app, '4.4.4.4')).status, 429);
  t += 60 * 60 * 1000 + 1;
  assert.equal((await post(app, '4.4.4.4')).status, 201);
});

test('verify rejected -> 403, unavailable -> 503; no room created', async () => {
  const rej = build({ verify: async () => ({ ok: false, reason: 'rejected' }) });
  const r1 = await post(rej.app, '5.5.5.5');
  assert.equal(r1.status, 403);
  assert.deepEqual(r1.body, { error: 'verify_failed' });
  assert.equal(rej.rooms.size, 0);
  const una = build({ verify: async () => ({ ok: false, reason: 'unavailable' }) });
  const r2 = await post(una.app, '5.5.5.5');
  assert.equal(r2.status, 503);
  assert.deepEqual(r2.body, { error: 'verify_unavailable' });
  assert.equal(una.rooms.size, 0);
});

test('pending verifications count toward the per-IP limit', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { app } = build({ verify: async () => { await gate; return { ok: true }; }, perIpPerHour: 1 });
  const first = post(app, '6.6.6.6').then((r) => r);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await post(app, '6.6.6.6')).status, 429);
  release();
  assert.equal((await first).status, 201);
});

test('concurrent creations at the cap: exactly one wins', async () => {
  const { app, rooms } = build({
    maxRooms: 1,
    verify: () => new Promise((r) => setTimeout(() => r({ ok: true }), 30)),
  });
  const [a, b] = await Promise.all([post(app, '7.7.7.1'), post(app, '7.7.7.2')]);
  assert.deepEqual([a.status, b.status].sort(), [201, 503]);
  const loser = a.status === 503 ? a : b;
  assert.deepEqual(loser.body, { error: 'capacity' });
  assert.equal(rooms.size, 1);
});
