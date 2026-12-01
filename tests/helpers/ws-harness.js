// In-process poker server with real sockets, for transport-level tests.
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');

const { addRoom } = require('../../lib/roomState');
const { createWsServer } = require('../../lib/wsServer');

const silent = { info() {}, warn() {}, error() {} };
const SESSION = { entitled: true, userId: 'hub-u1', teams: [], company: { id: 'co1', name: 'Acme' } };

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// verifySession refuses by default, so sockets are admitted by share token as guests.
async function startServer(t, { limits = {}, verifySession = async () => null, now, logger = silent } = {}) {
  const server = http.createServer();
  const rooms = new Map();
  const wsServer = createWsServer({ server, rooms, auth: { verifySession }, logger, limits, now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    wsServer.stop();
    wsServer.wss.clients.forEach((ws) => ws.terminate());
    await new Promise((resolve) => server.close(resolve));
  });
  return { port: server.address().port, wsServer, rooms };
}

function createRoomFor(server, displayName = 'Planning') {
  const { room } = addRoom(server.rooms, displayName);
  return { shareToken: room.shareToken, hostKey: room.hostKey };
}

// Resolves with the open socket, or with the HTTP status / error of a refused upgrade.
function connect(port, { ip, token } = {}) {
  return new Promise((resolve) => {
    const headers = ip ? { 'x-forwarded-for': ip } : {};
    const query = token ? `?token=${token}` : '';
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`, { headers });
    // Record from the start: the server's first message can arrive with the handshake.
    ws.received = [];
    ws.on('message', (data) => ws.received.push(JSON.parse(data)));
    ws.once('open', () => resolve({ ws }));
    ws.once('unexpected-response', (_req, res) => resolve({ status: res.statusCode }));
    ws.once('error', (err) => resolve({ error: err }));
  });
}

function closed(ws) {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)));
}

async function until(check, ms = 2000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('condition not met in time');
}

// Waits for a socket's messages in order: each next() only looks at messages
// after the one the previous call matched, so an old state never satisfies a new wait.
function inbox(ws) {
  const messages = ws.received;
  let cursor = 0;
  return {
    messages,
    async next(predicate, ms = 2000) {
      const find = () => messages.findIndex((m, i) => i >= cursor && predicate(m));
      await until(() => find() !== -1, ms);
      const index = find();
      cursor = index + 1;
      return messages[index];
    }
  };
}

const stateWhere = (check) => (m) => m.type === 'updateState' && check(m.payload);

// Connects by share token and logs in; resolves once this socket is seated and has its rejoin key.
async function joinAs(port, token, payload) {
  const { ws } = await connect(port, { token });
  assert.ok(ws, 'the upgrade was refused');
  const box = inbox(ws);
  const { payload: { id } } = await box.next((m) => m.type === 'yourId');
  const send = (type, body = {}) => ws.send(JSON.stringify({ type, payload: body }));
  send('login', payload);
  const joined = await box.next(stateWhere((s) => s.participants.some((p) => p.id === id)));
  const key = (await box.next((m) => m.type === 'rejoinKey')).payload.key;
  return { ws, box, id, send, key, joined: joined.payload };
}

module.exports = {
  SESSION,
  closed,
  connect,
  createRoomFor,
  deferred,
  inbox,
  joinAs,
  silent,
  startServer,
  stateWhere,
  until
};
