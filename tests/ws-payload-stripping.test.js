// Handlers receive the schema-validated payload, so keys the schema strips never reach them.
const test = require('node:test');
const assert = require('node:assert/strict');

// Wrap the handlers before wsServer loads, since it binds them at require time.
const handlers = require('../lib/wsHandlers');
const seen = { login: [], changeRole: [] };
for (const [type, name] of [['login', 'handleLogin'], ['changeRole', 'handleChangeRole']]) {
  const original = handlers[name];
  handlers[name] = (ctx) => {
    seen[type].push(ctx.payload);
    return original(ctx);
  };
}
const harness = require('./helpers/ws-harness');

test('stripped keys never reach a handler', async (t) => {
  const server = await harness.startServer(t);
  const { shareToken, hostKey } = harness.createRoomFor(server);
  const host = await harness.joinAs(server.port, shareToken, { name: 'Alice', hostKey, role: 'Facilitator', room: 'other' });

  host.send('changeRole', { targetUserId: host.id, newRole: 'Voter', extra: 'x' });
  await harness.until(() => seen.changeRole.length === 1);

  assert.deepEqual(seen.login[0], { name: 'Alice', hostKey });
  assert.deepEqual(seen.changeRole[0], { targetUserId: host.id, newRole: 'Voter' });
});
