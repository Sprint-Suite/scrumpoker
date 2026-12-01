const { isRoomExpired, normalizeFacilitators } = require('./roomState');
const { pruneHolds } = require('./guestSeats');

const EXPIRED_REASON = 'This room has expired.';

function closeRoom({ roomName, rooms, participants, sendToRoom, reason }) {
  sendToRoom(roomName, { type: 'sessionEnded', payload: { message: reason } });
  const sockets = [];
  for (const [id, participant] of Object.entries(participants)) {
    if (participant.roomName !== roomName) continue;
    sockets.push(participant.ws);
    delete participants[id];
  }
  rooms.delete(roomName);
  sockets.forEach((ws) => ws.close(1000));
}

function sweepRooms({ rooms, participants, sendToRoom, sendRoomState, now }) {
  for (const [roomName, room] of [...rooms]) {
    if (isRoomExpired(room, now)) {
      closeRoom({ roomName, rooms, participants, sendToRoom, reason: EXPIRED_REASON });
    } else if (pruneHolds(room, now)) {
      normalizeFacilitators(rooms, participants, roomName, now);
      sendRoomState(roomName);
    }
  }
}

module.exports = { EXPIRED_REASON, closeRoom, sweepRooms };
