const {
  isEligibleFacilitator,
  isRoomExpired,
  joinRoom,
  leaveRoom,
  normalizeFacilitators,
  reassignFacilitatorIfLeaving
} = require('./roomState');
const { closeRoom } = require('./roomSweep');
const {
  claimGuestKey,
  facilitatorSeatsTaken,
  hostKeyMatches,
  issueGuestKey,
  releaseGuest,
  takeOverGuest
} = require('./guestSeats');
const {
  MAX_FACILITATORS,
  ROLES,
  canChangeRole,
  canResetVotes,
  canRevealVotes,
  canVote,
  isFacilitator,
  isValidRole
} = require('./roles');

const VOTE_VALUES = Object.freeze(['0', '1', '2', '3', '5', '8', '13', '?']);

function sendError(sendToClient, ws, message) {
  sendToClient(ws, { type: 'error', payload: { message } });
}

// A socket that logs in again leaves its seat first, so a facilitator's own hold
// is recorded before the login that follows tries to claim it.
function leaveCurrentRoom({ userId, participants, rooms, sendRoomState, now }) {
  if (participants[userId]) {
    handleParticipantExit({ userId, participants, rooms, sendRoomState, now });
  }
}

function restoreHold({ room, roomName, userId, key }) {
  room.guestKeys.set(key, userId);
  const restored = room.facilitatorIds.length < MAX_FACILITATORS;
  if (restored) room.facilitatorIds.push(userId);
  return { roomName, role: restored ? ROLES.FACILITATOR : ROLES.VOTER, key };
}

function takeOverLive({ room, roomName, participants, oldId, userId, key, sendToClient }) {
  const role = takeOverGuest({ room, participants, oldId, newId: userId, sendToClient });
  return { roomName, role, key };
}

// Claims a held or live seat by guest key; null when the key holds nothing.
function resumeSeat(ctx, room, key) {
  const { ws, userId, participants, sendToClient, now } = ctx;
  const roomName = ws.anonRoom;
  const claim = claimGuestKey(room, key, now);
  if (claim?.kind === 'hold') return restoreHold({ room, roomName, userId, key });
  if (claim?.kind === 'live' && participants[claim.participantId]) {
    return takeOverLive({ room, roomName, participants, oldId: claim.participantId, userId, key, sendToClient });
  }
  return null;
}

function seatHost(room, roomName, userId, now) {
  const seated = facilitatorSeatsTaken(room, now) < MAX_FACILITATORS;
  if (seated) room.facilitatorIds.push(userId);
  room.hostGuestKey = issueGuestKey(room, userId);
  return { roomName, role: seated ? ROLES.FACILITATOR : ROLES.VOTER, key: room.hostGuestKey };
}

function guestLinkValid(ws, rooms, now) {
  const room = ws.anonRoom && ws.anonToken ? rooms.get(ws.anonRoom) : null;
  return Boolean(room && room.shareToken === ws.anonToken && !isRoomExpired(room, now));
}

function admitGuest(ctx, payload) {
  const { ws, userId, rooms, sendToClient, now } = ctx;
  const roomName = ws.anonRoom;
  if (roomName) leaveCurrentRoom(ctx);
  if (!guestLinkValid(ws, rooms, now)) {
    sendError(sendToClient, ws, 'This room has closed or the link is invalid.');
    ws.close(1000);
    return null;
  }
  const room = joinRoom(rooms, roomName, userId, now);
  room.claimed = true;
  const isHost = hostKeyMatches(room, payload.hostKey);
  const seat = resumeSeat(ctx, room, isHost ? room.hostGuestKey : payload.rejoinKey);
  if (seat) return seat;
  if (isHost) return seatHost(room, roomName, userId, now);
  return { roomName, role: ROLES.VOTER, key: issueGuestKey(room, userId) };
}

function handleLogin(ctx) {
  const { ws, userId, payload, participants, rooms, sendToClient, sendRoomState, now = Date.now() } = ctx;
  if (!payload || !payload.name) {
    return sendError(sendToClient, ws, 'Login requires a name.');
  }
  const name = String(payload.name).slice(0, 80);
  const admission = admitGuest({ ...ctx, now }, payload);
  if (!admission) return;
  const { roomName, role, key } = admission;

  ws.name = name;
  ws.role = role;
  ws.roomName = roomName;
  participants[userId] = { id: userId, ws, name, role, vote: null, roomName };

  normalizeFacilitators(rooms, participants, roomName, now);
  sendRoomState(roomName);
  sendToClient(ws, { type: 'rejoinKey', payload: { key } });
}

function handleVote({ ws, currentUser, payload, rooms, sendToClient, sendRoomState }) {
  if (!currentUser) {
    return sendError(sendToClient, ws, 'Not logged in.');
  }
  if (!canVote(currentUser.role)) {
    return sendError(sendToClient, ws, 'Observers cannot vote.');
  }

  const roomName = currentUser.roomName;
  const room = rooms.get(roomName) || {};
  if (room.votesRevealed) {
    return sendError(sendToClient, ws, 'Votes already revealed.');
  }

  if (!payload || typeof payload.vote === 'undefined') {
    return sendError(sendToClient, ws, 'Invalid vote payload.');
  }
  if (!VOTE_VALUES.includes(payload.vote)) {
    return sendError(sendToClient, ws, 'Invalid vote value.');
  }

  currentUser.vote = payload.vote;
  sendRoomState(roomName);
}

function handleRevealVotes({ ws, currentUser, rooms, sendToClient, sendRoomState }) {
  if (!currentUser) {
    return sendError(sendToClient, ws, 'Not logged in.');
  }
  if (!canRevealVotes(currentUser.role)) {
    return sendError(sendToClient, ws, 'Only Facilitator can reveal votes.');
  }

  const roomName = currentUser.roomName;
  const room = rooms.get(roomName);
  if (room) {
    room.votesRevealed = true;
  }
  sendRoomState(roomName);
}

function resetParticipantVotes(participants, roomName) {
  Object.values(participants)
    .filter((participant) => participant.roomName === roomName)
    .forEach((participant) => {
      participant.vote = null;
    });
}

function handleStartNextRound({ ws, currentUser, participants, rooms, sendToClient, sendRoomState }) {
  if (!currentUser) {
    return sendError(sendToClient, ws, 'Not logged in.');
  }
  if (!canResetVotes(currentUser.role)) {
    return sendError(sendToClient, ws, 'Only Facilitator can start the next round.');
  }

  const roomName = currentUser.roomName;
  const room = rooms.get(roomName);
  if (!room) {
    return sendError(sendToClient, ws, 'Room not found.');
  }
  if (!room.votesRevealed) {
    return sendError(sendToClient, ws, 'Reveal votes before starting the next round.');
  }

  room.votesRevealed = false;
  resetParticipantVotes(participants, roomName);
  sendRoomState(roomName);
}

function handleResetVotes({ ws, currentUser, participants, rooms, sendToClient, sendRoomState }) {
  if (!currentUser) {
    return sendError(sendToClient, ws, 'Not logged in.');
  }
  if (!canResetVotes(currentUser.role)) {
    return sendError(sendToClient, ws, 'Only Facilitator can reset votes.');
  }

  const roomName = currentUser.roomName;
  const room = rooms.get(roomName);
  if (room) {
    room.votesRevealed = false;
  }

  resetParticipantVotes(participants, roomName);

  sendRoomState(roomName);
}

function handleEndSession({ ws, currentUser, participants, rooms, sendToClient, sendToRoom, roomSockets }) {
  if (!currentUser) {
    return sendError(sendToClient, ws, 'Not logged in.');
  }
  if (!canResetVotes(currentUser.role)) {
    return sendError(sendToClient, ws, 'Only Facilitator can end the session.');
  }

  const roomName = currentUser.roomName;
  const room = rooms.get(roomName);
  if (!room) {
    return sendError(sendToClient, ws, 'Room not found.');
  }

  closeRoom({ roomName, rooms, participants, sendToRoom, reason: 'Session ended by facilitator.', roomSockets });
}

// Checks a changeRole request; returns { error } or the resolved change.
function resolveRoleChange(currentUser, payload, participants, rooms) {
  if (!currentUser) return { error: 'Not logged in.' };

  const { targetUserId, newRole } = payload || {};
  if (!newRole) return { error: 'Missing new role.' };
  if (!isValidRole(newRole)) return { error: 'Invalid role.' };

  const uid = targetUserId || currentUser.id;
  const target = participants[uid];
  if (!target) return { error: 'User not found.' };
  if (!canChangeRole(currentUser.role, currentUser.id, uid)) {
    return { error: 'Only Facilitator can change others’ roles.' };
  }

  const roomName = currentUser.roomName;
  const room = rooms.get(roomName);
  if (!room) return { error: 'Room not found.' };
  if (target.roomName !== roomName) return { error: 'Target user is not in your room.' };

  const grantError = isFacilitator(newRole) && facilitatorGrantError(currentUser, target);
  if (grantError) return { error: grantError };
  return { uid, target, newRole, room, roomName };
}

function facilitatorGrantError(currentUser, target) {
  if (!isFacilitator(currentUser.role)) return 'Only a Facilitator can grant the Facilitator role.';
  return null;
}

function handleChangeRole(ctx) {
  const { ws, currentUser, payload, participants, rooms, sendToClient, sendRoomState, now = Date.now() } = ctx;
  const change = resolveRoleChange(currentUser, payload, participants, rooms);
  if (change.error) {
    return sendError(sendToClient, ws, change.error);
  }
  const { uid, target, newRole, room, roomName } = change;
  const refusal = updateFacilitatorList(room, participants, { roomName, uid, promoting: isFacilitator(newRole), now });
  if (refusal) {
    return sendError(sendToClient, ws, refusal);
  }

  target.role = newRole;
  normalizeFacilitators(rooms, participants, roomName, now);
  sendRoomState(roomName);
}

// Adds or removes uid on the room's facilitator list. Returns a refusal message,
// leaving the list untouched, when the change is not allowed. Unexpired holds
// count towards the cap, so a held seat is never given away.
function updateFacilitatorList(room, participants, { roomName, uid, promoting, now }) {
  const ids = room.facilitatorIds;
  if (promoting) {
    if (ids.includes(uid)) return null;
    if (facilitatorSeatsTaken(room, now) >= MAX_FACILITATORS) return 'A room can have at most two facilitators.';
    room.facilitatorIds = [...ids, uid];
    return null;
  }
  if (!ids.includes(uid)) return null;

  const remaining = ids.filter((id) => id !== uid);
  if (remaining.length === 0) {
    // The last facilitator is stepping down: hand over to someone else in the room
    // so it is never left without anyone able to reveal or reset votes.
    const replacementId = Array.from(room.users).find(
      (id) => id !== uid && isEligibleFacilitator(room, participants, roomName, id)
    );
    if (!replacementId) return 'Assign another facilitator before leaving the facilitator role.';
    remaining.push(replacementId);
  }
  room.facilitatorIds = remaining;
  return null;
}

function handleParticipantExit({ userId, participants, rooms, sendRoomState, now = Date.now() }) {
  const participant = participants[userId];
  if (!participant) return null;

  const roomName = participant.roomName;
  const held = rooms.get(roomName);
  if (held) {
    releaseGuest(held, userId, { holdSeat: held.facilitatorIds.includes(userId), now });
  }
  leaveRoom(rooms, roomName, userId, now);
  const room = reassignFacilitatorIfLeaving({ rooms, participants, roomName, userId, now });

  delete participants[userId];

  if (room) {
    sendRoomState(roomName);
  }

  return room;
}

module.exports = {
  VOTE_VALUES,
  handleChangeRole,
  handleEndSession,
  handleLogin,
  handleParticipantExit,
  handleResetVotes,
  handleRevealVotes,
  handleStartNextRound,
  handleVote
};
