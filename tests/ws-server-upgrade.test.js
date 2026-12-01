const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { decideUpgrade } = require('../lib/wsServer');
const { addRoom, ROOM_IDLE_MS, ROOM_UNCLAIMED_MS } = require('../lib/roomState');
const { closed, connect, createRoomFor, joinAs, startServer, until } = require('./helpers/ws-harness');

test('decideUpgrade: valid room token -> anonymous room', () => {
  const rooms = new Map();
  const { roomKey, room } = addRoom(rooms, 'Planning', 1000);
  const d = decideUpgrade({ url: `/ws?token=${room.shareToken}`, rooms, now: 1000 });
  assert.deepEqual(d, { ok: true, anonRoom: roomKey, anonToken: room.shareToken });
});

test('decideUpgrade: missing or bad token -> 401', () => {
  const rooms = new Map();
  addRoom(rooms, 'Planning', 1000);
  assert.deepEqual(decideUpgrade({ url: '/ws', rooms, now: 1000 }), { ok: false, status: 401 });
  assert.deepEqual(decideUpgrade({ url: '/ws?token=nope', rooms, now: 1000 }), { ok: false, status: 401 });
});

test('decideUpgrade: token of an expired room -> 401', () => {
  const rooms = new Map();
  const { room } = addRoom(rooms, 'Planning', 1000);
  const d = decideUpgrade({ url: `/ws?token=${room.shareToken}`, rooms, now: 1000 + ROOM_UNCLAIMED_MS + 1 });
  assert.deepEqual(d, { ok: false, status: 401 });
});

test('upgrade without token -> 401', async (t) => {
  const server = await startServer(t);
  createRoomFor(server);
  assert.equal((await connect(server.port)).status, 401);
});

test('upgrade with a valid token -> open', async (t) => {
  const server = await startServer(t);
  const { ws } = await connect(server.port, { token: createRoomFor(server).shareToken });
  assert.ok(ws);
  ws.close();
});

test('cookie alone is ignored', async (t) => {
  const server = await startServer(t);
  createRoomFor(server);
  const status = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers: { cookie: 'poker_session=valid' } });
    ws.once('open', () => { ws.close(); resolve('open'); });
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
  });
  assert.equal(status, 401);
});

test('upgrade with the token of an expired room -> 401', async (t) => {
  let clock = 1000;
  const server = await startServer(t, { now: () => clock, limits: { roomSweepMs: 3_600_000 } });
  const { shareToken } = createRoomFor(server, 'Planning', 1000);
  clock += ROOM_UNCLAIMED_MS + 1;
  assert.equal((await connect(server.port, { token: shareToken })).status, 401);
});

test('the room sweep timer closes an expired room, and stop() clears it', async (t) => {
  let clock = 1000;
  const server = await startServer(t, { now: () => clock, limits: { roomSweepMs: 20 } });
  const { shareToken, hostKey } = createRoomFor(server, 'Planning', 1000);
  const { ws } = await joinAs(server.port, shareToken, { name: 'Alice', hostKey });
  const code = closed(ws);
  clock += ROOM_IDLE_MS + 1;
  await until(() => server.rooms.size === 0);
  assert.equal(await code, 1000);

  server.wsServer.stop();
  createRoomFor(server, 'Later', 1000);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(server.rooms.size, 1, 'no sweep runs after stop()');
});
