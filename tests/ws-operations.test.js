const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const harness = require('./helpers/ws-harness');

const repoRoot = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port, getLogs) {
  const deadline = Date.now() + 5000;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) {
        return response.json();
      }
      lastError = new Error(`Health returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`Server did not become healthy: ${lastError?.message || 'unknown error'}\n${getLogs()}`);
}

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 1000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const TURNSTILE_ENV = { TURNSTILE_SITE_KEY: 'test-site-key', TURNSTILE_SECRET_KEY: 'test-secret' };

function spawnServer(env) {
  return spawn(process.execPath, ['server.js'], {
    cwd: repoRoot,
    env: { ...process.env, NODE_ENV: 'test', ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

async function startServerProcess(t) {
  const port = await getFreePort();
  const child = spawnServer({ PORT: String(port), ...TURNSTILE_ENV });

  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });

  t.after(() => stopProcess(child));

  await waitForHealth(port, () => output);
  return { port };
}

function waitForMessage(ws, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
      ws.off('close', onClose);
    }

    function onMessage(raw) {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch (error) {
        cleanup();
        reject(error);
        return;
      }

      if (predicate(message)) {
        cleanup();
        resolve(message);
      }
    }

    function onError(error) {
      cleanup();
      reject(error);
    }

    function onClose() {
      cleanup();
      reject(new Error('WebSocket closed before expected message'));
    }

    ws.on('message', onMessage);
    ws.on('error', onError);
    ws.on('close', onClose);
  });
}

async function connectClient(t, port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
  t.after(() => {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  });

  const idMessage = await waitForMessage(
    ws,
    (message) => message.type === 'yourId' && message.payload?.id
  );

  return {
    id: idMessage.payload.id,
    ws
  };
}

function send(ws, type, payload) {
  ws.send(JSON.stringify({ type, payload }));
}

function waitForState(ws, predicate, timeoutMs) {
  return waitForMessage(
    ws,
    (message) => message.type === 'updateState' && predicate(message.payload),
    timeoutMs
  ).then((message) => message.payload);
}

function findParticipant(state, name) {
  return state.participants.find((participant) => participant.name === name);
}

async function login(client, payload) {
  const statePromise = waitForState(
    client.ws,
    (state) => Boolean(findParticipant(state, payload.name))
  );

  send(client.ws, 'login', payload);

  return statePromise;
}

test('health endpoint reports a running app', async (t) => {
  const { port } = await startServerProcess(t);
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, 'ok');
  assert.match(body.version, /^\d+\.\d+\.\d+/);
  assert.match(body.commit, /^[0-9a-f]{7,12}$/);
  assert.equal(typeof body.uptime, 'number');
  assert.equal(body.rooms, 0);
});

for (const missing of Object.keys(TURNSTILE_ENV)) {
  test(`server refuses to start without ${missing}`, async (t) => {
    const env = { PORT: String(await getFreePort()), ...TURNSTILE_ENV, [missing]: '' };
    const child = spawnServer(env);
    t.after(() => stopProcess(child));
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.notEqual(code, 0);
  });
}

test('admin routes are removed (404)', async (t) => {
  const { port } = await startServerProcess(t);
  const keysRes = await fetch(`http://127.0.0.1:${port}/api/admin/keys`);
  assert.equal(keysRes.status, 404);

  const sessionRes = await fetch(`http://127.0.0.1:${port}/api/admin/session`);
  assert.equal(sessionRes.status, 404);
});

test('WebSocket upgrade without a valid token is rejected with 401', async (t) => {
  const { port } = await startServerProcess(t);

  await new Promise((resolve, reject) => {
    // No cookie header — server must reject the upgrade with 401.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    let assertionRan = false;

    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('no upgrade response within timeout — 401 was never observed'));
    }, 5000);

    ws.once('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      assertionRan = true;
      assert.equal(res.statusCode, 401);
      ws.terminate();
      resolve();
    });

    ws.once('open', () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error('upgrade unexpectedly succeeded — expected 401 rejection'));
    });

    ws.once('error', (err) => {
      // A raw socket error before any HTTP response means we never saw the 401.
      // Only treat it as a pass if the assertion already ran via unexpected-response.
      if (!assertionRan) {
        clearTimeout(timer);
        reject(new Error(`socket error before 401 response was observed: ${err.message}`));
      }
    });
  });
});

async function inProcessRoom(t) {
  const server = await harness.startServer(t);
  const { shareToken, hostKey } = harness.createRoomFor(server);
  const connect = () => connectClient(t, server.port, shareToken);
  return { server, hostKey, connect };
}

test('WebSocket workflow covers login, voting, reveal, reset, and role limits', async (t) => {
  const { hostKey, connect } = await inProcessRoom(t);

  const alice = await connect();
  const aliceInitialState = await login(alice, { name: 'Alice', hostKey });

  assert.equal(findParticipant(aliceInitialState, 'Alice').role, 'Facilitator');
  assert.deepEqual(aliceInitialState.facilitatorIds, [alice.id]);

  const bob = await connect();
  const aliceSeesBob = waitForState(alice.ws, (state) => Boolean(findParticipant(state, 'Bob')));
  const bobInitialState = await login(bob, { name: 'Bob' });
  await aliceSeesBob;

  assert.equal(findParticipant(bobInitialState, 'Bob').role, 'Voter');
  assert.equal(bobInitialState.participants.length, 2);

  const oscar = await connect();
  await login(oscar, { name: 'Oscar' });
  const oscarObserves = waitForState(oscar.ws, (state) => findParticipant(state, 'Oscar')?.role === 'Observer');
  send(oscar.ws, 'changeRole', { newRole: 'Observer' });
  await oscarObserves;

  const staleSetItemError = waitForMessage(
    alice.ws,
    (message) => message.type === 'error' && message.payload?.message === 'Unknown type: setRoundItem'
  );
  send(alice.ws, 'setRoundItem', { itemTitle: 'Checkout flow' });
  await staleSetItemError;

  const staleStartNextItemError = waitForMessage(
    alice.ws,
    (message) => message.type === 'error' && message.payload?.message === 'Unknown type: startNextItem'
  );
  send(alice.ws, 'startNextItem', {});
  await staleStartNextItemError;

  const observerVoteError = waitForMessage(
    oscar.ws,
    (message) => message.type === 'error' && message.payload?.message === 'Observers cannot vote.'
  );
  send(oscar.ws, 'vote', { vote: '8' });
  await observerVoteError;

  const voterRevealError = waitForMessage(
    bob.ws,
    (message) => message.type === 'error' && message.payload?.message === 'Only Facilitator can reveal votes.'
  );
  send(bob.ws, 'revealVotes', {});
  await voterRevealError;

  const aliceSeesBobVote = waitForState(
    alice.ws,
    (state) => findParticipant(state, 'Bob')?.vote === '5' && state.votesRevealed === false
  );
  send(bob.ws, 'vote', { vote: '5' });
  await aliceSeesBobVote;

  const bobSeesReveal = waitForState(
    bob.ws,
    (state) =>
      state.votesRevealed === true &&
      findParticipant(state, 'Bob')?.vote === '5'
  );
  send(alice.ws, 'revealVotes', {});
  await bobSeesReveal;

  const bobSeesReset = waitForState(
    bob.ws,
    (state) =>
      state.votesRevealed === false &&
      state.participants.every((participant) => participant.vote === null)
  );
  send(alice.ws, 'resetVotes', {});
  await bobSeesReset;

  const aliceSeesSecondVote = waitForState(
    alice.ws,
    (state) => findParticipant(state, 'Bob')?.vote === '8' && state.votesRevealed === false
  );
  send(bob.ws, 'vote', { vote: '8' });
  await aliceSeesSecondVote;

  const bobSeesSecondReveal = waitForState(
    bob.ws,
    (state) =>
      state.votesRevealed === true &&
      findParticipant(state, 'Bob')?.vote === '8'
  );
  send(alice.ws, 'revealVotes', {});
  await bobSeesSecondReveal;

  const bobSeesNextItem = waitForState(
    bob.ws,
    (state) =>
      state.votesRevealed === false &&
      state.participants.every((participant) => participant.vote === null)
  );
  send(alice.ws, 'startNextRound', {});
  await bobSeesNextItem;

  const bobRoleChanged = waitForState(
    bob.ws,
    (state) => findParticipant(state, 'Bob')?.role === 'Observer'
  );
  send(alice.ws, 'changeRole', { targetUserId: bob.id, newRole: 'Observer' });
  await bobRoleChanged;

  const nonFacilitatorRoleError = waitForMessage(
    bob.ws,
    (message) => message.type === 'error' && message.payload?.message.includes('Only Facilitator')
  );
  send(bob.ws, 'changeRole', { targetUserId: alice.id, newRole: 'Voter' });
  await nonFacilitatorRoleError;
});

test('facilitator can end a room session for every participant', async (t) => {
  const { server, hostKey, connect } = await inProcessRoom(t);

  const alice = await connect();
  await login(alice, { name: 'Alice', hostKey });

  const bob = await connect();
  await login(bob, { name: 'Bob' });

  const voterEndSessionError = waitForMessage(
    bob.ws,
    (message) => message.type === 'error' && message.payload?.message === 'Only Facilitator can end the session.'
  );
  send(bob.ws, 'endSession', {});
  await voterEndSessionError;

  const bobClosed = harness.closed(bob.ws);
  const aliceEnded = waitForMessage(
    alice.ws,
    (message) => message.type === 'sessionEnded' && message.payload?.message === 'Session ended by facilitator.'
  );
  const bobEnded = waitForMessage(
    bob.ws,
    (message) => message.type === 'sessionEnded' && message.payload?.message === 'Session ended by facilitator.'
  );

  send(alice.ws, 'endSession', {});
  await Promise.all([aliceEnded, bobEnded]);

  assert.equal(server.rooms.size, 0);
  assert.equal(await bobClosed, 1000);
});

test('a room that expires after the socket opens is refused at login before the sweep runs', async (t) => {
  const clock = { now: 1_000_000 };
  const server = await harness.startServer(t, { now: () => clock.now, limits: { roomSweepMs: 3_600_000 } });
  const { shareToken, hostKey } = harness.createRoomFor(server);
  const [room] = server.rooms.values();
  room.createdAt = clock.now;
  const { ws } = await harness.connect(server.port, { token: shareToken });
  const box = harness.inbox(ws);
  clock.now += 600_001;
  ws.send(JSON.stringify({ type: 'login', payload: { name: 'Late', hostKey } }));
  const error = await box.next((m) => m.type === 'error');
  assert.equal(error.payload.message, 'This room has closed or the link is invalid.');
});

test('message to a room past its 8h deadline closes the sockets', async (t) => {
  const clock = { now: 1_000_000 };
  const server = await harness.startServer(t, { now: () => clock.now, limits: { roomSweepMs: 3_600_000 } });
  const { shareToken, hostKey } = harness.createRoomFor(server);
  const [room] = server.rooms.values();
  room.createdAt = clock.now;
  const alice = await harness.joinAs(server.port, shareToken, { name: 'Alice', hostKey });
  const closing = harness.closed(alice.ws);
  clock.now += 28_800_001;
  room.lastActive = clock.now;
  alice.send('vote', { vote: '5' });
  const ended = await alice.box.next((m) => m.type === 'sessionEnded');
  assert.equal(ended.payload.message, 'This room has expired.');
  assert.equal(await closing, 1000);
  assert.equal(server.rooms.size, 0);
});
