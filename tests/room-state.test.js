const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ROOM_IDLE_MS,
  ROOM_MAX_LIFETIME_MS,
  ROOM_UNCLAIMED_MS,
  addRoom,
  createRoom,
  isRoomExpired,
  normalizeFacilitators,
  expireRooms,
  getRoomParticipants,
  getRoomState,
  joinRoom,
  leaveRoom,
  reassignFacilitatorIfLeaving,
  touchRoom
} = require('../lib/roomState');

function participant(id, roomName, overrides = {}) {
  return {
    id,
    ws: { socket: id },
    name: id,
    role: 'Voter',
    vote: null,
    roomName,
    ...overrides
  };
}

test('joinRoom creates and updates room membership', () => {
  const rooms = new Map();

  const createdRoom = joinRoom(rooms, 'alpha', 'alice', 100);
  const updatedRoom = joinRoom(rooms, 'alpha', 'bob', 150);

  assert.equal(createdRoom, updatedRoom);
  assert.deepEqual([...updatedRoom.users], ['alice', 'bob']);
  assert.equal(updatedRoom.lastActive, 150);
  assert.equal(updatedRoom.votesRevealed, false);
  assert.deepEqual(updatedRoom.facilitatorIds, []);
});

test('leaveRoom updates activity and keeps the room when it empties', () => {
  const rooms = new Map();
  joinRoom(rooms, 'alpha', 'alice', 100);
  joinRoom(rooms, 'alpha', 'bob', 100);

  const roomAfterAliceLeaves = leaveRoom(rooms, 'alpha', 'alice', 200);
  assert.deepEqual([...roomAfterAliceLeaves.users], ['bob']);
  assert.equal(roomAfterAliceLeaves.lastActive, 200);

  const roomAfterBobLeaves = leaveRoom(rooms, 'alpha', 'bob', 300);
  assert.equal(roomAfterBobLeaves.users.size, 0);
  assert.equal(rooms.has('alpha'), true);
});

test('addRoom creates a room with 32-hex key, shareToken and hostKey, unclaimed', () => {
  const rooms = new Map();
  const { roomKey, room } = addRoom(rooms, 'Sprint 12', 500);

  const values = [roomKey, room.shareToken, room.hostKey];
  for (const value of values) assert.match(value, /^[0-9a-f]{32}$/);
  assert.equal(new Set(values).size, 3);
  assert.equal(room.claimed, false);
  assert.equal(room.hostGuestKey, null);
  assert.equal(room.displayName, 'Sprint 12');
  assert.equal(room.createdAt, 500);
  assert.equal(rooms.get(roomKey), room);
});

test('isRoomExpired applies the unclaimed, lifetime and idle deadlines', () => {
  const unclaimed = createRoom(1000);
  assert.equal(isRoomExpired(unclaimed, 1000 + ROOM_UNCLAIMED_MS), false);
  assert.equal(isRoomExpired(unclaimed, 1000 + ROOM_UNCLAIMED_MS + 1), true);

  const claimed = createRoom(1000);
  claimed.claimed = true;
  claimed.lastActive = 1000 + ROOM_UNCLAIMED_MS + 1;
  assert.equal(isRoomExpired(claimed, 1000 + ROOM_UNCLAIMED_MS + 1), false);

  claimed.lastActive = 1000 + ROOM_MAX_LIFETIME_MS + 1;
  assert.equal(isRoomExpired(claimed, 1000 + ROOM_MAX_LIFETIME_MS), false);
  assert.equal(isRoomExpired(claimed, 1000 + ROOM_MAX_LIFETIME_MS + 1), true);

  claimed.lastActive = 5000;
  assert.equal(isRoomExpired(claimed, 5000 + ROOM_IDLE_MS), false);
  assert.equal(isRoomExpired(claimed, 5000 + ROOM_IDLE_MS + 1), true);
});

test('expireRooms removes only expired rooms and returns their keys', () => {
  const rooms = new Map();
  const stale = createRoom(0);
  const fresh = createRoom(0);
  fresh.claimed = true;
  fresh.lastActive = ROOM_UNCLAIMED_MS;
  rooms.set('stale', stale);
  rooms.set('fresh', fresh);

  const expired = expireRooms(rooms, ROOM_UNCLAIMED_MS + 1);

  assert.deepEqual(expired, ['stale']);
  assert.equal(rooms.has('stale'), false);
  assert.equal(rooms.has('fresh'), true);
});

test('touchRoom refreshes activity and keeps a claimed room alive', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'active', 'alice', 100);
  room.claimed = true;

  const touched = touchRoom(rooms, 'active', 100 + ROOM_IDLE_MS);
  assert.equal(touched.lastActive, 100 + ROOM_IDLE_MS);
  assert.deepEqual(expireRooms(rooms, 100 + ROOM_IDLE_MS + 1), []);

  assert.equal(touchRoom(rooms, 'missing'), null);
});

test('getRoomParticipants filters by room and strips sockets', () => {
  const participants = {
    alice: participant('alice', 'alpha', { vote: '5' }),
    bob: participant('bob', 'alpha'),
    oscar: participant('oscar', 'beta')
  };

  assert.deepEqual(getRoomParticipants(participants, 'alpha'), [
    {
      id: 'alice',
      name: 'alice',
      role: 'Voter',
      vote: '5',
      roomName: 'alpha'
    },
    {
      id: 'bob',
      name: 'bob',
      role: 'Voter',
      vote: null,
      roomName: 'alpha'
    }
  ]);
});

test('getRoomState projects room reveal and facilitator state', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'alice', 100);
  room.votesRevealed = true;
  room.facilitatorIds = ['alice'];
  room.displayName = 'Alpha';

  const participants = {
    alice: participant('alice', 'alpha', { role: 'Facilitator', vote: '8' })
  };

  const state = getRoomState(rooms, participants, 'alpha');
  assert.deepEqual(state, {
    type: 'updateState',
    payload: {
      participants: [
        {
          id: 'alice',
          name: 'alice',
          role: 'Facilitator',
          vote: '8',
          roomName: 'alpha'
        }
      ],
      votesRevealed: true,
      facilitatorIds: ['alice'],
      shareToken: rooms.get('alpha').shareToken,
      displayName: 'Alpha'
    }
  });
});

test('normalizeFacilitators chooses the first room member when needed', () => {
  const rooms = new Map();
  joinRoom(rooms, 'alpha', 'alice', 100);
  joinRoom(rooms, 'alpha', 'bob', 100);

  const participants = {
    alice: participant('alice', 'alpha', { authed: true }),
    bob: participant('bob', 'alpha', { authed: true })
  };

  assert.deepEqual(normalizeFacilitators(rooms, participants, 'alpha'), ['alice']);
  assert.deepEqual(rooms.get('alpha').facilitatorIds, ['alice']);
  assert.equal(participants.alice.role, 'Facilitator');
  assert.equal(participants.bob.role, 'Voter');
});

test('reassignFacilitatorIfLeaving promotes the next room member', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'alice', 100);
  joinRoom(rooms, 'alpha', 'bob', 100);
  room.facilitatorIds = ['alice'];

  const participants = {
    alice: participant('alice', 'alpha', { role: 'Facilitator', authed: true }),
    bob: participant('bob', 'alpha', { authed: true })
  };

  leaveRoom(rooms, 'alpha', 'alice', 200);
  reassignFacilitatorIfLeaving({ rooms, participants, roomName: 'alpha', userId: 'alice' });

  assert.deepEqual(rooms.get('alpha').facilitatorIds, ['bob']);
  assert.equal(participants.bob.role, 'Facilitator');
});

test("a created room has a non-empty hex shareToken and is findable by it", () => {
  const { joinRoom, findRoomByToken } = require("../lib/roomState");
  const rooms = new Map();
  joinRoom(rooms, "co1-planning", "u1");
  const room = rooms.get("co1-planning");
  assert.match(room.shareToken, /^[0-9a-f]{32}$/);
  assert.equal(findRoomByToken(rooms, room.shareToken), "co1-planning");
  assert.equal(findRoomByToken(rooms, "nope"), null);
  assert.equal(findRoomByToken(rooms, ""), null);
});

test('getRoomState includes the room shareToken', () => {
  const { joinRoom, getRoomState } = require('../lib/roomState');
  const rooms = new Map();
  joinRoom(rooms, 'co1-r', 'u1');
  const state = getRoomState(rooms, {}, 'co1-r');
  assert.match(state.payload.shareToken, /^[0-9a-f]{32}$/);
});

test('getRoomParticipants does not leak the socket', () => {
  const { getRoomParticipants } = require('../lib/roomState');
  const participants = { u1: { id: 'u1', ws: {}, name: 'U', role: 'Voter', vote: null, roomName: 'co1-r' } };
  const out = getRoomParticipants(participants, 'co1-r');
  assert.equal(out.length, 1);
  assert.equal(out[0].ws, undefined);
  assert.equal(out[0].name, 'U');
});

test('normalizeFacilitators promotes the longest-present participant', () => {
  const rooms = new Map();
  joinRoom(rooms, 'co1-r', 'anon1');
  joinRoom(rooms, 'co1-r', 'anon2');
  const participants = {
    anon1: { id: 'anon1', role: 'Voter', roomName: 'co1-r' },
    anon2: { id: 'anon2', role: 'Voter', roomName: 'co1-r' },
  };
  assert.deepEqual(normalizeFacilitators(rooms, participants, 'co1-r'), ['anon1']);
  assert.equal(participants.anon1.role, 'Facilitator');
});

test('normalizeFacilitators keeps a co-facilitator when one leaves', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'alice', 100);
  joinRoom(rooms, 'alpha', 'bob', 100);
  joinRoom(rooms, 'alpha', 'carol', 100);
  room.facilitatorIds = ['alice', 'bob'];
  const participants = {
    alice: participant('alice', 'alpha', { role: 'Facilitator', authed: true }),
    bob: participant('bob', 'alpha', { role: 'Facilitator', authed: true }),
    carol: participant('carol', 'alpha', { authed: true })
  };

  leaveRoom(rooms, 'alpha', 'alice', 200);
  reassignFacilitatorIfLeaving({ rooms, participants, roomName: 'alpha', userId: 'alice' });

  assert.deepEqual(room.facilitatorIds, ['bob']);
  assert.equal(participants.carol.role, 'Voter');
});

test('normalizeFacilitators drops missing, cross-room and duplicate ids and caps the list', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'alice', 100);
  joinRoom(rooms, 'alpha', 'bob', 100);
  joinRoom(rooms, 'alpha', 'carol', 100);
  joinRoom(rooms, 'alpha', 'guest', 100);
  joinRoom(rooms, 'beta', 'dave', 100);
  const participants = {
    alice: participant('alice', 'alpha', { authed: true }),
    bob: participant('bob', 'alpha', { authed: true }),
    carol: participant('carol', 'alpha', { authed: true }),
    guest: participant('guest', 'alpha', { authed: false }),
    dave: participant('dave', 'beta', { authed: true })
  };
  room.facilitatorIds = ['ghost', 'dave', 'guest', 'alice', 'alice', 'bob', 'carol'];

  assert.deepEqual(normalizeFacilitators(rooms, participants, 'alpha'), ['guest', 'alice']);
  assert.equal(participants.dave.role, 'Voter', 'a cross-room id is never promoted');
  assert.equal(participants.guest.role, 'Facilitator');
  assert.equal(participants.carol.role, 'Voter');
  assert.equal(participants.alice.role, 'Facilitator');
  assert.equal(participants.bob.role, 'Voter');
});

test('normalizeFacilitators hands a leaving guest facilitator seat to the next guest', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'g1', 100);
  joinRoom(rooms, 'alpha', 'g2', 100);
  const participants = {
    g1: participant('g1', 'alpha', { authed: false }),
    g2: participant('g2', 'alpha', { authed: false })
  };
  room.facilitatorIds = ['g1'];

  assert.deepEqual(normalizeFacilitators(rooms, participants, 'alpha'), ['g1']);

  leaveRoom(rooms, 'alpha', 'g1', 200);
  reassignFacilitatorIfLeaving({ rooms, participants, roomName: 'alpha', userId: 'g1' });

  assert.deepEqual(room.facilitatorIds, ['g2']);
  assert.equal(participants.g2.role, 'Facilitator');
});

test('normalizeFacilitators demotes a Facilitator role that is not on the list', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'alice', 100);
  joinRoom(rooms, 'alpha', 'bob', 100);
  room.facilitatorIds = ['alice'];
  const participants = {
    alice: participant('alice', 'alpha', { role: 'Facilitator', authed: true }),
    bob: participant('bob', 'alpha', { role: 'Facilitator', authed: true })
  };

  normalizeFacilitators(rooms, participants, 'alpha');

  assert.equal(participants.bob.role, 'Voter');
});

test('normalizeFacilitators demotes a stale participant of this room who is no longer a member', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'alice', 100);
  room.facilitatorIds = ['alice', 'stale'];
  const participants = {
    alice: participant('alice', 'alpha', { role: 'Facilitator', authed: true }),
    stale: participant('stale', 'alpha', { role: 'Facilitator', authed: true })
  };

  normalizeFacilitators(rooms, participants, 'alpha');

  assert.deepEqual(room.facilitatorIds, ['alice']);
  assert.equal(participants.stale.role, 'Voter');
});


test('normalizeFacilitators promotes the longest-present guest when no facilitator and no hold', () => {
  const rooms = new Map();
  joinRoom(rooms, 'alpha', 'a', 100);
  joinRoom(rooms, 'alpha', 'b', 100);
  const participants = {
    a: participant('a', 'alpha', { authed: false }),
    b: participant('b', 'alpha', { authed: false })
  };

  normalizeFacilitators(rooms, participants, 'alpha', 1000);

  assert.deepEqual(rooms.get('alpha').facilitatorIds, ['a']);
});

test('normalizeFacilitators does not promote while a facilitator hold is unexpired', () => {
  const rooms = new Map();
  const room = joinRoom(rooms, 'alpha', 'a', 100);
  room.holds.set('k', 2000);
  const participants = { a: participant('a', 'alpha', { authed: false }) };

  normalizeFacilitators(rooms, participants, 'alpha', 1000);
  assert.deepEqual(room.facilitatorIds, []);

  normalizeFacilitators(rooms, participants, 'alpha', 2000);
  assert.deepEqual(room.facilitatorIds, ['a']);
});
