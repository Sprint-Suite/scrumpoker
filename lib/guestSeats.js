const { randomBytes, timingSafeEqual } = require('node:crypto');

const { MAX_FACILITATORS } = require('./roles');

const GUEST_HOLD_MS = 120000;

function issueGuestKey(room, participantId) {
  const key = randomBytes(16).toString('hex');
  room.guestKeys.set(key, participantId);
  return key;
}

function keyOf(room, participantId) {
  for (const [key, id] of room.guestKeys) {
    if (id === participantId) return key;
  }
  return null;
}

function claimGuestKey(room, key, now) {
  if (!key) return null;
  if (room.guestKeys.has(key)) {
    return { kind: 'live', participantId: room.guestKeys.get(key) };
  }
  const expiresAt = room.holds.get(key);
  if (expiresAt === undefined) return null;
  room.holds.delete(key);
  return now < expiresAt ? { kind: 'hold' } : null;
}

function recordHold(room, key, now) {
  for (const [held, expiresAt] of room.holds) {
    if (expiresAt <= now) room.holds.delete(held);
  }
  while (room.holds.size >= MAX_FACILITATORS) {
    const [soonest] = [...room.holds].sort((a, b) => a[1] - b[1])[0];
    room.holds.delete(soonest);
  }
  room.holds.set(key, now + GUEST_HOLD_MS);
}

function pruneHolds(room, now) {
  let removed = false;
  for (const [key, expiresAt] of room.holds) {
    if (expiresAt <= now) {
      room.holds.delete(key);
      removed = true;
    }
  }
  return removed;
}

function activeHoldCount(room, now) {
  let count = 0;
  for (const expiresAt of room.holds.values()) {
    if (expiresAt > now) count++;
  }
  return count;
}

function facilitatorSeatsTaken(room, now) {
  return room.facilitatorIds.length + activeHoldCount(room, now);
}

function hostKeyMatches(room, presented) {
  if (typeof presented !== 'string' || typeof room.hostKey !== 'string') return false;
  const expected = Buffer.from(room.hostKey);
  const given = Buffer.from(presented);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

function releaseGuest(room, participantId, { holdSeat, now }) {
  const key = keyOf(room, participantId);
  if (!key) return;
  room.guestKeys.delete(key);
  if (holdSeat) recordHold(room, key, now);
}

// Moves a live guest's place to a new connection without running the exit path,
// which would record a hold and could promote a waiting participant mid-swap.
function takeOverGuest({ room, participants, oldId, newId, sendToClient }) {
  const old = participants[oldId];
  room.users.delete(oldId);
  room.users.add(newId);
  const index = room.facilitatorIds.indexOf(oldId);
  if (index !== -1) room.facilitatorIds[index] = newId;
  room.guestKeys.set(keyOf(room, oldId), newId);
  delete participants[oldId];
  old.ws.replaced = true;
  sendToClient(old.ws, { type: 'replaced', payload: {} });
  old.ws.close(4000, 'Replaced');
  return old.role;
}

module.exports = {
  GUEST_HOLD_MS,
  activeHoldCount,
  claimGuestKey,
  facilitatorSeatsTaken,
  hostKeyMatches,
  issueGuestKey,
  keyOf,
  pruneHolds,
  releaseGuest,
  takeOverGuest
};
