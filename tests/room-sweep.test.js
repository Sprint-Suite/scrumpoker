const test = require('node:test');
const assert = require('node:assert/strict');

const { closeRoom, sweepRooms } = require('../lib/roomSweep');
const { GUEST_HOLD_MS, pruneHolds } = require('../lib/guestSeats');
const { ROOM_IDLE_MS, createRoom, joinRoom } = require('../lib/roomState');

function fakeSocket() {
  const socket = { sent: [], closed: [] };
  socket.send = (data) => socket.sent.push(JSON.parse(data));
  socket.close = (code) => socket.closed.push(code);
  return socket;
}

function seat(rooms, participants, roomName, id, now) {
  joinRoom(rooms, roomName, id, now);
  participants[id] = { id, roomName, role: 'Voter', ws: fakeSocket() };
}

function sendTo(participants) {
  return (roomName, message) => {
    for (const p of Object.values(participants)) {
      if (p.roomName === roomName) p.ws.send(JSON.stringify(message));
    }
  };
}

test('closeRoom tells everyone, removes the room and closes each socket with 1000', () => {
  const rooms = new Map();
  const participants = {};
  seat(rooms, participants, 'r', 'a', 0);
  seat(rooms, participants, 'r', 'b', 0);
  const sockets = [participants.a.ws, participants.b.ws];
  closeRoom({ roomName: 'r', rooms, participants, sendToRoom: sendTo(participants), reason: 'Bye.' });
  assert.equal(rooms.has('r'), false);
  assert.deepEqual(Object.keys(participants), []);
  for (const socket of sockets) {
    assert.deepEqual(socket.sent, [{ type: 'sessionEnded', payload: { message: 'Bye.' } }]);
    assert.deepEqual(socket.closed, [1000]);
  }
});

test('sweep closes expired rooms and their sockets', () => {
  const rooms = new Map();
  const participants = {};
  seat(rooms, participants, 'old', 'a', 0);
  rooms.get('old').claimed = true;
  seat(rooms, participants, 'fresh', 'b', ROOM_IDLE_MS);
  rooms.get('fresh').claimed = true;
  const oldSocket = participants.a.ws;
  sweepRooms({
    rooms, participants, sendToRoom: sendTo(participants), sendRoomState() {}, now: ROOM_IDLE_MS + 1
  });
  assert.deepEqual([...rooms.keys()], ['fresh']);
  assert.deepEqual(oldSocket.sent, [{ type: 'sessionEnded', payload: { message: 'This room has expired.' } }]);
  assert.deepEqual(oldSocket.closed, [1000]);
  assert.deepEqual(participants.b.ws.closed, []);
});

test('sweep promotes after the hold expires', () => {
  const rooms = new Map();
  const participants = {};
  rooms.set('r', createRoom(0));
  seat(rooms, participants, 'r', 'first', 0);
  seat(rooms, participants, 'r', 'second', 0);
  const room = rooms.get('r');
  room.claimed = true;
  room.holds.set('k', GUEST_HOLD_MS);
  const states = [];
  const run = (now) => sweepRooms({
    rooms, participants, sendToRoom() {}, sendRoomState: (name) => states.push(name), now
  });
  run(GUEST_HOLD_MS - 1);
  assert.deepEqual(room.facilitatorIds, []);
  assert.equal(states.length, 0);
  run(GUEST_HOLD_MS + 1);
  assert.deepEqual(room.facilitatorIds, ['first']);
  assert.deepEqual(states, ['r']);
  run(GUEST_HOLD_MS + 2);
  assert.equal(states.length, 1);
});

test('pruneHolds removes only expired holds and reports whether it did', () => {
  const room = createRoom(0);
  room.holds.set('gone', 10);
  room.holds.set('kept', 100);
  assert.equal(pruneHolds(room, 50), true);
  assert.deepEqual([...room.holds.keys()], ['kept']);
  assert.equal(pruneHolds(room, 50), false);
});
