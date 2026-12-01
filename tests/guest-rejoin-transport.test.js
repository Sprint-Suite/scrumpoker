// Real sockets: a guest's rejoin key reaches only its owner and takes over a stale connection.
const test = require('node:test');
const assert = require('node:assert/strict');

const { closed, createRoomFor, joinAs, startServer, stateWhere } = require('./helpers/ws-harness');

async function hostInRoom(server) {
  const { shareToken, hostKey } = createRoomFor(server);
  const host = await joinAs(server.port, shareToken, { name: 'Alice', hostKey });
  return { ...host, token: shareToken, hostKey };
}

const guestConnect = (port, token, name, rejoinKey) => joinAs(port, token, { name, ...(rejoinKey ? { rejoinKey } : {}) });

async function grantedGuest(t, port, alice) {
  const guest = await guestConnect(port, alice.token, 'Guest');
  t.after(() => guest.ws.terminate());
  alice.send('changeRole', { targetUserId: guest.id, newRole: 'Facilitator' });
  await guest.box.next(stateWhere((s) => s.facilitatorIds.includes(guest.id)));
  return guest;
}

test('the rejoin key reaches only its owner', async (t) => {
  const server = await startServer(t);
  const { port } = server;
  const alice = await hostInRoom(server);
  t.after(() => alice.ws.terminate());
  const guest = await guestConnect(port, alice.token, 'Guest');
  const other = await guestConnect(port, alice.token, 'Other');
  t.after(() => { guest.ws.terminate(); other.ws.terminate(); });
  await alice.box.next(stateWhere((s) => s.participants.length === 3));
  assert.notEqual(guest.key, other.key);
  for (const seen of [alice.ws.received, other.ws.received.filter((m) => m.type !== 'rejoinKey')]) {
    assert.equal(JSON.stringify(seen).includes(guest.key), false);
  }
  for (const seen of [alice.ws.received, guest.ws.received, other.ws.received]) {
    assert.equal(JSON.stringify(seen).includes(alice.hostKey), false);
  }
});

test('a guest facilitator whose socket drops rejoins as Facilitator', async (t) => {
  const server = await startServer(t);
  const { port } = server;
  const alice = await hostInRoom(server);
  t.after(() => alice.ws.terminate());
  const guest = await grantedGuest(t, port, alice);
  guest.ws.terminate();
  await alice.box.next(stateWhere((s) => s.facilitatorIds.length === 1 && s.participants.length === 1));

  const back = await guestConnect(port, alice.token, 'Guest', guest.key);
  t.after(() => back.ws.terminate());
  assert.ok(back.joined.facilitatorIds.includes(back.id));
  assert.equal(back.joined.facilitatorIds.length, 2);
});

test('a second connection with the key replaces the first, and the old socket cannot take the place back', async (t) => {
  const server = await startServer(t);
  const { port, wsServer } = server;
  const alice = await hostInRoom(server);
  t.after(() => alice.ws.terminate());
  const guest = await grantedGuest(t, port, alice);
  const closing = closed(guest.ws);
  const serverSide = [...wsServer.wss.clients].find((c) => c.userId === guest.id);

  const second = await guestConnect(port, alice.token, 'Guest', guest.key);
  t.after(() => second.ws.terminate());
  await guest.box.next((m) => m.type === 'replaced');
  assert.equal(await closing, 4000);

  assert.ok(second.joined.facilitatorIds.includes(second.id));
  assert.equal(second.joined.participants.some((p) => p.id === guest.id), false);

  // A login the old socket had in flight is delivered after the swap; the server must ignore it.
  serverSide.emit('message', JSON.stringify({ type: 'login', payload: { name: 'Guest', rejoinKey: guest.key } }));
  alice.send('changeRole', { targetUserId: second.id, newRole: 'Voter' });
  const settled = await second.box.next((m) => m.type === 'replaced' || stateWhere((st) => !st.facilitatorIds.includes(second.id))(m));
  assert.notEqual(settled.type, 'replaced', 'the old socket\'s resent login took the place from the new connection');
  assert.equal(settled.payload.participants.length, 2);
  assert.ok(settled.payload.participants.some((p) => p.id === second.id));
});
