// Real sockets against an in-process server: admission, cleanup and flood limits.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const { SESSION, closed, connect, createRoomFor, deferred, silent, startServer, until } = require('./helpers/ws-harness');

test('slots are reserved before auth, so concurrent upgrades cannot overshoot the per-IP cap', async (t) => {
  const gate = deferred();
  const { port } = await startServer(t, { limits: { perIp: 2 }, verifySession: () => gate.promise });

  const pending = [connect(port), connect(port)];
  const third = await connect(port);
  assert.equal(third.status, 429);

  gate.resolve(SESSION);
  const opened = await Promise.all(pending);
  assert.ok(opened.every((r) => r.ws));
  opened.forEach((r) => r.ws.close());
});

test('the global cap refuses with 503 across IPs while auth is pending', async (t) => {
  const gate = deferred();
  const { port } = await startServer(t, { limits: { global: 1 }, verifySession: () => gate.promise });

  const first = connect(port, { ip: '203.0.113.1' });
  assert.equal((await connect(port, { ip: '203.0.113.2' })).status, 503);
  gate.resolve(SESSION);
  (await first).ws.close();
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

function rawUpgrade(port) {
  const raw = net.connect(port, '127.0.0.1');
  raw.on('error', () => {});
  raw.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + 'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
  return raw;
}

test('a client that disconnects during auth keeps its slot until auth settles', async (t) => {
  const gate = deferred();
  const { port, wsServer } = await startServer(t, { limits: { perIp: 1 }, verifySession: () => gate.promise });

  const raw = rawUpgrade(port);
  await until(() => wsServer.limitStats().open === 1);
  raw.destroy();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(wsServer.limitStats().open, 1, 'the pending hub call still holds the slot');

  gate.resolve(SESSION);
  await until(() => wsServer.limitStats().open === 0);
});

test('repeated disconnects during a hung auth cannot stack up auth calls past the cap', async (t) => {
  let calls = 0;
  const { port, wsServer } = await startServer(t, {
    limits: { perIp: 2 },
    verifySession: () => { calls += 1; return new Promise(() => {}); }
  });

  for (let i = 0; i < 2; i += 1) {
    const raw = rawUpgrade(port);
    await until(() => calls === i + 1);
    raw.destroy();
  }
  assert.equal((await connect(port)).status, 429);
  assert.equal(calls, 2);
  assert.equal(wsServer.limitStats().open, 2);
});

test('an upgrade past its deadline is dropped, and a late auth result does not upgrade it', async (t) => {
  const gate = deferred();
  const { port, wsServer } = await startServer(t, { limits: { upgradeDeadlineMs: 100 }, verifySession: () => gate.promise });

  const result = await connect(port);
  assert.ok(!result.ws, 'the socket never opens');
  assert.equal(wsServer.limitStats().open, 1, 'the slot is held while auth is still pending');

  gate.resolve(SESSION);
  await until(() => wsServer.limitStats().open === 0);
  assert.equal(wsServer.wss.clients.size, 0);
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
