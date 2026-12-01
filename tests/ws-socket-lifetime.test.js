const test = require('node:test');
const assert = require('node:assert/strict');
const { ROOM_IDLE_MS } = require('../lib/roomState');
const { closed, connect, createRoomFor, inbox, joinAs, startServer, until } = require('./helpers/ws-harness');

const ended = (m) => m.type === 'sessionEnded';

// Resolves with the close code, or 'still open' if the socket outlives ms.
function closedWithin(ws, ms = 2000) {
  return Promise.race([closed(ws), new Promise((r) => setTimeout(() => r('still open'), ms).unref())]);
}

async function lurk(port, token) {
  const { ws } = await connect(port, { token });
  assert.ok(ws, 'the upgrade was refused');
  return { ws, closing: closedWithin(ws) };
}

test('endSession closes sockets that never logged in and frees their slots', async (t) => {
  const s = await startServer(t);
  const { shareToken, hostKey } = createRoomFor(s);
  const host = await joinAs(s.port, shareToken, { name: 'Host', hostKey });
  const lurkers = [];
  for (let i = 0; i < 5; i++) lurkers.push(await lurk(s.port, shareToken));
  host.send('endSession');
  const codes = await Promise.all(lurkers.map((l) => l.closing));
  assert.deepEqual(codes, [1000, 1000, 1000, 1000, 1000]);
  for (const { ws } of lurkers) assert.ok(ws.received.some(ended));
  await until(() => s.wsServer.limitStats().open === 0);
});

test('logout closes the socket', async (t) => {
  const s = await startServer(t);
  const { shareToken } = createRoomFor(s);
  const guest = await joinAs(s.port, shareToken, { name: 'Guest' });
  const closing = closedWithin(guest.ws);
  guest.send('logout');
  assert.equal(await closing, 1000);
  await until(() => s.wsServer.limitStats().open === 0);
});

test('a socket that does not log in before the deadline is closed with 1008', async (t) => {
  const s = await startServer(t, { limits: { loginDeadlineMs: 100 } });
  const { shareToken } = createRoomFor(s);
  const idle = await lurk(s.port, shareToken);
  const guest = await joinAs(s.port, shareToken, { name: 'Guest' });
  assert.equal(await idle.closing, 1008);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(guest.ws.readyState, 1, 'a logged-in socket outlives the deadline');
});

test('the expiry sweep closes unseated sockets too', async (t) => {
  let clock = 1_000_000;
  const s = await startServer(t, { now: () => clock, limits: { roomSweepMs: 50 } });
  createRoomFor(s, 'Planning', clock);
  const { shareToken } = [...s.rooms.values()][0];
  const idle = await lurk(s.port, shareToken);
  clock += 10 * 60 * 1000 + 1;
  assert.equal(await idle.closing, 1000);
  assert.ok(idle.ws.received.some(ended));
  assert.equal(s.rooms.size, 0);
  await until(() => s.wsServer.limitStats().open === 0);
});

test('a login refused because the room expired closes the socket', async (t) => {
  let clock = 1_000_000;
  const s = await startServer(t, { now: () => clock, limits: { roomSweepMs: 3_600_000 } });
  const { shareToken } = createRoomFor(s, 'Planning', clock);
  const { ws, closing } = await lurk(s.port, shareToken);
  const box = inbox(ws);
  clock += 10 * 60 * 1000 + 1;
  ws.send(JSON.stringify({ type: 'login', payload: { name: 'Late' } }));
  await box.next((m) => m.type === 'error');
  assert.equal(await closing, 1000);
});

test('a disconnect after the idle deadline closes the room instead of reviving it', async (t) => {
  let clock = 1_000_000;
  const s = await startServer(t, { now: () => clock, limits: { roomSweepMs: 3_600_000 } });
  const { shareToken, hostKey } = createRoomFor(s, 'Planning', clock);
  const host = await joinAs(s.port, shareToken, { name: 'Host', hostKey });
  const guest = await joinAs(s.port, shareToken, { name: 'Guest' });
  const guestClosing = closedWithin(guest.ws);
  clock += ROOM_IDLE_MS + 1;
  host.ws.close();
  await until(() => !s.wsServer.participants[host.id]);
  assert.equal((await connect(s.port, { token: shareToken })).status, 401);
  assert.equal(s.rooms.size, 0);
  assert.equal(await guestClosing, 1000);
  assert.ok(guest.ws.received.some(ended));
});
