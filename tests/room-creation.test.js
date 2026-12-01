const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { createAttemptLog, createRoomHandler, readPerIpPerHour } = require('../lib/roomCreation');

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

test('the 11th attempt from one IPv6 /64 is limited across addresses', async () => {
  const { app } = build();
  for (let i = 1; i <= 10; i++) assert.equal((await post(app, `2001:db8:a:b::${i}`)).status, 201);
  const res = await post(app, '2001:db8:a:b:ffff::77');
  assert.equal(res.status, 429);
  assert.equal((await post(app, '2001:db8:a:c::1')).status, 201, 'another /64 is unaffected');
});

function counting(opts = {}) {
  const seen = { calls: 0, warnings: [] };
  const logger = { warn: (...args) => seen.warnings.push(args) };
  const verify = async () => { seen.calls++; return { ok: true }; };
  return { seen, ...build({ maxTrackedIps: 1, logger, verify, ...opts }) };
}

test('past the tracked-IP cap a new client is served, with one warning per window', async () => {
  const { app, seen } = counting();
  assert.equal((await post(app, '8.8.8.1')).status, 201);
  assert.equal((await post(app, '8.8.8.2')).status, 201);
  assert.equal((await post(app, '8.8.8.3')).status, 201);
  assert.equal(seen.calls, 3);
  assert.equal(seen.warnings.length, 1);
  assert.ok(!JSON.stringify(seen.warnings).includes('tok'));
});

test('past the tracked-IP cap one untracked client is refused on its 11th attempt without verify', async () => {
  const { app, seen } = counting();
  await post(app, '8.8.8.1');
  for (let i = 0; i < 10; i++) assert.equal((await post(app, '9.9.9.9')).status, 201);
  const res = await post(app, '9.9.9.9');
  assert.equal(res.status, 429);
  assert.deepEqual(res.body, { error: 'rate_limited' });
  assert.equal(seen.calls, 11);
});

test('many untracked clients exhaust the overflow aggregate -> 503 capacity without verify', async () => {
  const { app, seen } = counting({ maxRooms: 1000 });
  await post(app, '8.8.8.1');
  for (let i = 0; i < 300; i++) assert.equal((await post(app, `10.0.${i >> 8}.${i & 255}`)).status, 201);
  const res = await post(app, '10.9.9.9');
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: 'capacity' });
  assert.equal(seen.calls, 301);
});

test('a tracked client is unaffected by an exhausted sketch and aggregate', async () => {
  const { app } = counting({ maxRooms: 1000 });
  assert.equal((await post(app, '8.8.8.1')).status, 201);
  for (let i = 0; i < 10; i++) await post(app, '9.9.9.9');
  assert.equal((await post(app, '9.9.9.9')).status, 429);
  for (let i = 0; i < 290; i++) await post(app, `10.0.${i >> 8}.${i & 255}`);
  assert.equal((await post(app, '10.9.9.9')).status, 503);
  for (let i = 0; i < 9; i++) assert.equal((await post(app, '8.8.8.1')).status, 201);
  assert.equal((await post(app, '8.8.8.1')).status, 429);
});

test('an overflow client that later becomes tracked keeps its count', async () => {
  let t = 1_000_000;
  const { app } = counting({ now: () => t });
  await post(app, '8.8.8.1');
  t += 59 * 60 * 1000;
  for (let i = 0; i < 6; i++) assert.equal((await post(app, '9.9.9.9')).status, 201);
  t += 60 * 1000 + 1;
  for (let i = 0; i < 4; i++) assert.equal((await post(app, '9.9.9.9')).status, 201);
  assert.equal((await post(app, '9.9.9.9')).status, 429);
});

test('a request prunes only its own IP; others wait for the periodic sweep', () => {
  let t = 1_000_000;
  const log = createAttemptLog(() => t, { maxTrackedIps: 100, sweepEveryMs: 60_000 });
  for (let i = 0; i < 50; i++) assert.equal(log.tryRecord(`9.9.9.${i}`, 10), 'ok');
  t += 60 * 60 * 1000 - 30_000;
  log.tryRecord('9.9.9.0', 10);
  t += 30_001;
  log.tryRecord('9.9.9.0', 10);
  assert.equal(log.trackedIps(), 50, 'a per-request call must not scan other IPs');
  t += 60_000;
  log.tryRecord('9.9.9.0', 10);
  assert.equal(log.trackedIps(), 1, 'the periodic sweep drops every stale IP');
});

test('stale IPs swept on schedule free the cap for new ones', () => {
  let t = 1_000_000;
  const log = createAttemptLog(() => t, { maxTrackedIps: 1, sweepEveryMs: 60_000 });
  assert.equal(log.tryRecord('a', 10), 'ok');
  assert.equal(log.tryRecord('b', 10), 'full');
  t += 60 * 60 * 1000 + 1;
  assert.equal(log.tryRecord('b', 10), 'ok');
});

test('readPerIpPerHour defaults to 10 and reads a positive integer', () => {
  assert.equal(readPerIpPerHour({}), 10);
  assert.equal(readPerIpPerHour({ ROOM_CREATE_PER_IP_PER_HOUR: '1000' }), 1000);
  assert.equal(readPerIpPerHour({ ROOM_CREATE_PER_IP_PER_HOUR: '10000' }), 10000);
});

for (const bad of ['0', '-1', '1.5', 'abc', '10x', '10001']) {
  test(`readPerIpPerHour rejects ${bad}`, () => {
    assert.throws(() => readPerIpPerHour({ ROOM_CREATE_PER_IP_PER_HOUR: bad }), /ROOM_CREATE_PER_IP_PER_HOUR/);
  });
}

test('the overflow warning fires once per highest window, even when the clock steps back', async () => {
  const BUCKET_MS = 30 * 60 * 1000;
  let t = 1000 * BUCKET_MS + 10 * 1000;
  const { app, seen } = counting({ now: () => t, maxRooms: 1000 });
  await post(app, '8.8.8.1');
  await post(app, '8.8.8.2');
  assert.equal(seen.warnings.length, 1);
  t -= 63 * 1000;
  await post(app, '8.8.8.3');
  t += 63 * 1000;
  await post(app, '8.8.8.4');
  assert.equal(seen.warnings.length, 1, 'a backward step and return do not re-warn');
  t += BUCKET_MS;
  await post(app, '8.8.8.5');
  assert.equal(seen.warnings.length, 2, 'a new, later window warns again');
});
