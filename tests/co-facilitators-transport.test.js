// Real sockets: facilitator powers follow the live role, so a demotion bites at once.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createRoomFor, joinAs, startServer, stateWhere } = require('./helpers/ws-harness');

const errorSaying = (text) => (m) => m.type === 'error' && m.payload.message === text;

test('a co-facilitator can run the room, and loses those powers the moment they are demoted', async (t) => {
  const server = await startServer(t);
  const { shareToken, hostKey } = createRoomFor(server);
  const alice = await joinAs(server.port, shareToken, { name: 'Alice', hostKey });
  const bob = await joinAs(server.port, shareToken, { name: 'Bob' });
  t.after(() => { alice.ws.close(); bob.ws.close(); });

  alice.send('changeRole', { targetUserId: bob.id, newRole: 'Facilitator' });
  await bob.box.next(stateWhere((s) => s.facilitatorIds.length === 2));

  bob.send('revealVotes');
  await alice.box.next(stateWhere((s) => s.votesRevealed));

  alice.send('changeRole', { targetUserId: bob.id, newRole: 'Voter' });
  await bob.box.next(stateWhere((s) => s.facilitatorIds.length === 1 && s.facilitatorIds[0] === alice.id));

  bob.send('resetVotes');
  await bob.box.next(errorSaying('Only Facilitator can reset votes.'));
  bob.send('endSession');
  await bob.box.next(errorSaying('Only Facilitator can end the session.'));
  assert.ok(!alice.box.messages.some((m) => m.type === 'sessionEnded'));
});
