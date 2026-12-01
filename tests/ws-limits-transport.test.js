// Real sockets against an in-process server: admission, cleanup and flood limits.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const { closed, connect, createRoomFor, silent, startServer, until } = require('./helpers/ws-harness');

test('the per-IP cap refuses with 429 once the slots are taken', async (t) => {
  const server = await startServer(t, { limits: { perIp: 2 } });
  const { shareToken: token } = createRoomFor(server);
  const open = [await connect(server.port, { token }), await connect(server.port, { token })];
  assert.ok(open.every((r) => r.ws));
  assert.equal((await connect(server.port, { token })).status, 429);
  open.forEach((r) => r.ws.close());
});

test('the global cap refuses with 503 across IPs', async (t) => {
  const server = await startServer(t, { limits: { global: 1 } });
  const { shareToken: token } = createRoomFor(server);
  const first = await connect(server.port, { ip: '203.0.113.1', token });
  assert.equal((await connect(server.port, { ip: '203.0.113.2', token })).status, 503);
  first.ws.close();
});

test('a refused upgrade releases its slot', async (t) => {
  const server = await startServer(t, { limits: { perIp: 1 } });
  assert.equal((await connect(server.port)).status, 401);
  await until(() => server.wsServer.limitStats().open === 0);
});

test('closing a socket frees its slot', async (t) => {
  const server = await startServer(t, { limits: { perIp: 1 } });
  const { port, wsServer } = server;
  const { shareToken: token } = createRoomFor(server);
  const { ws } = await connect(port, { token });
  assert.equal((await connect(port, { token })).status, 429);
  ws.close();
  await until(() => wsServer.limitStats().open === 0);
  const again = await connect(port, { token });
  assert.ok(again.ws);
  again.ws.close();
});

test('a malformed handshake releases its slot', async (t) => {
  const { port, wsServer } = await startServer(t, { limits: { perIp: 1 } });
  const raw = net.connect(port, '127.0.0.1');
  await new Promise((r) => raw.once('connect', r));
  raw.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + 'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: bad\r\n\r\n');
  raw.resume(); // read the 400 so the close is observed
  await new Promise((r) => raw.once('close', r));
  await until(() => wsServer.limitStats().open === 0);
});

test('forwarded client IPs are limited separately', async (t) => {
  const server = await startServer(t, { limits: { perIp: 1 } });
  const { shareToken: token } = createRoomFor(server);
  const a = await connect(server.port, { ip: '203.0.113.1', token });
  const b = await connect(server.port, { ip: '203.0.113.2', token });
  assert.ok(a.ws && b.ws);
  assert.equal((await connect(server.port, { ip: '203.0.113.1', token })).status, 429);
  a.ws.close();
  b.ws.close();
});

test('a message flood closes the socket with 1008 and nothing after the limit is processed', async (t) => {
  const server = await startServer(t, { limits: { bucketCapacity: 3, bucketRefillPerSec: 1 } });
  const { wsServer } = server;
  const { ws } = await connect(server.port, { token: createRoomFor(server).shareToken });
  const code = closed(ws);
  for (let i = 0; i < 3; i += 1) ws.send('not json');
  ws.send(JSON.stringify({ type: 'login', payload: { name: 'Late' } }));
  ws.send(JSON.stringify({ type: 'login', payload: { name: 'Later' } }));

  assert.equal(await code, 1008);
  assert.deepEqual(Object.keys(wsServer.participants), []);
});

test('a tripped socket stays ignored even after its bucket refills', async (t) => {
  let clock = 1000;
  // Jump the clock the moment the limit trips, so the next frame finds a full bucket.
  const logger = { ...silent, warn: (_obj, msg) => { if (/message rate/.test(msg)) clock += 60_000; } };
  const server = await startServer(t, {
    limits: { bucketCapacity: 1, bucketRefillPerSec: 1 },
    now: () => clock,
    logger
  });
  const { wsServer } = server;
  const { ws } = await connect(server.port, { token: createRoomFor(server).shareToken });
  const code = closed(ws);
  ws.send('not json');
  ws.send('not json');
  ws.send(JSON.stringify({ type: 'login', payload: { name: 'Late' } }));

  assert.equal(await code, 1008);
  assert.deepEqual(Object.keys(wsServer.participants), []);
});
