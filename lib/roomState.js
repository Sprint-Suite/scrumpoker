const { MAX_FACILITATORS, ROLES } = require('./roles');
const { randomBytes } = require('node:crypto');

const { activeHoldCount } = require('./guestSeats');

const ROOM_IDLE_MS = 3_600_000;
const ROOM_MAX_LIFETIME_MS = 28_800_000;
const ROOM_UNCLAIMED_MS = 600_000;

function createRoom(now = Date.now(), displayName = null) {
  return {
    users: new Set(),
    lastActive: now,
    votesRevealed: false,
    facilitatorIds: [],
    guestKeys: new Map(),
    holds: new Map(),
    shareToken: randomBytes(16).toString('hex'),
    createdAt: now,
    claimed: false,
    hostKey: randomBytes(16).toString('hex'),
    hostGuestKey: null,
    displayName
  };
}

function addRoom(rooms, displayName, now = Date.now()) {
  const roomKey = randomBytes(16).toString('hex');
  const room = createRoom(now, displayName);
  rooms.set(roomKey, room);
  return { roomKey, room };
}

function findRoomByToken(rooms, token) {
  if (!token) return null;
  for (const [roomName, room] of rooms.entries()) {
    if (room.shareToken === token) return roomName;
  }
  return null;
}

function joinRoom(rooms, roomName, userId, now = Date.now()) {
  if (!rooms.has(roomName)) {
    rooms.set(roomName, createRoom(now));
  }

  const room = rooms.get(roomName);
  room.users.add(userId);
  room.lastActive = now;
  return room;
}

function leaveRoom(rooms, roomName, userId, now = Date.now()) {
  const room = rooms.get(roomName);
  if (!room) return null;

  room.users.delete(userId);
  room.lastActive = now;
  return room;
}

function touchRoom(rooms, roomName, now = Date.now()) {
  const room = rooms.get(roomName);
  if (room) {
    room.lastActive = now;
  }

  return room || null;
}

function isRoomExpired(room, now) {
  if (!room.claimed) return now - room.createdAt > ROOM_UNCLAIMED_MS;
  return now - room.createdAt > ROOM_MAX_LIFETIME_MS || now - room.lastActive > ROOM_IDLE_MS;
}

function expireRooms(rooms, now = Date.now()) {
  const expiredRoomNames = [];
  for (const [roomName, room] of rooms.entries()) {
    if (isRoomExpired(room, now)) {
      rooms.delete(roomName);
      expiredRoomNames.push(roomName);
    }
  }
  return expiredRoomNames;
}

function getRoomParticipants(participants, roomName) {
  return Object.values(participants)
    .filter((participant) => participant.roomName === roomName)
    .map(({ ws, ...rest }) => rest);
}

function getRoomState(rooms, participants, roomName) {
  const room = rooms.get(roomName) || {};

  return {
    type: 'updateState',
    payload: {
      participants: getRoomParticipants(participants, roomName),
      votesRevealed: room.votesRevealed || false,
      facilitatorIds: room.facilitatorIds || [],
      shareToken: room.shareToken || null,
      displayName: room.displayName || null
    }
  };
}

function isRoomParticipant(room, participants, roomName, id) {
  return room.users.has(id) && participants[id]?.roomName === roomName;
}

function isEligibleFacilitator(room, participants, roomName, id) {
  return isRoomParticipant(room, participants, roomName, id);
}

// room.facilitatorIds is the source of truth: it is cut to unique ids of people in the room (guests included),
// topped up from the room if empty, and participant roles are made to match it.
function normalizeFacilitators(rooms, participants, roomName, now = Date.now()) {
  const room = rooms.get(roomName);
  if (!room) return [];

  const inRoom = (id) => isRoomParticipant(room, participants, roomName, id);
  const kept = [...new Set(room.facilitatorIds || [])].filter(inRoom).slice(0, MAX_FACILITATORS);
  if (kept.length === 0 && activeHoldCount(room, now) === 0) {
    const next = Array.from(room.users).find((id) => isEligibleFacilitator(room, participants, roomName, id));
    if (next) kept.push(next);
  }
  room.facilitatorIds = kept;

  for (const participant of Object.values(participants)) {
    if (participant.roomName !== roomName) continue;
    if (kept.includes(participant.id)) participant.role = ROLES.FACILITATOR;
    else if (participant.role === ROLES.FACILITATOR) participant.role = ROLES.VOTER;
  }
  return kept;
}

function reassignFacilitatorIfLeaving({ rooms, participants, roomName, userId, now = Date.now() }) {
  const room = rooms.get(roomName);
  if (!room) return null;

  room.facilitatorIds = (room.facilitatorIds || []).filter((id) => id !== userId);
  normalizeFacilitators(rooms, participants, roomName, now);
  return room;
}

module.exports = {
  ROOM_IDLE_MS,
  ROOM_MAX_LIFETIME_MS,
  ROOM_UNCLAIMED_MS,
  addRoom,
  createRoom,
  expireRooms,
  findRoomByToken,
  getRoomParticipants,
  getRoomState,
  isEligibleFacilitator,
  isRoomExpired,
  isRoomParticipant,
  joinRoom,
  leaveRoom,
  normalizeFacilitators,
  reassignFacilitatorIfLeaving,
  touchRoom
};
