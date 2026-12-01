const { WebSocket } = require('ws');
const { isRoomExpired, normalizeFacilitators } = require('./roomState');
const { pruneHolds } = require('./guestSeats');

const EXPIRED_REASON = 'This room has expired.';

const NO_SOCKETS = () => [];

// Seated sockets hear through sendToRoom; every other socket upgraded for the
// room (roomSockets) is told directly. All of them are closed.
function closeRoom({ roomName, rooms, participants, sendToRoom, reason, roomSockets = NO_SOCKETS }) {
  const message = { type: 'sessionEnded', payload: { message: reason } };
  sendToRoom(roomName, message);
  const seated = new Set();
  for (const [id, participant] of Object.entries(participants)) {
    if (participant.roomName !== roomName) continue;
    seated.add(participant.ws);
    delete participants[id];
  }
  const unseated = [...roomSockets(roomName)].filter((ws) => !seated.has(ws));
  for (const ws of unseated) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
  rooms.delete(roomName);
  [...seated, ...unseated].forEach((ws) => ws.close(1000));
}

function sweepRooms({ rooms, participants, sendToRoom, sendRoomState, now, roomSockets }) {
  for (const [roomName, room] of [...rooms]) {
    if (isRoomExpired(room, now)) {
      closeRoom({ roomName, rooms, participants, sendToRoom, reason: EXPIRED_REASON, roomSockets });
    } else if (pruneHolds(room, now)) {
      normalizeFacilitators(rooms, participants, roomName, now);
      sendRoomState(roomName);
    }
  }
}

module.exports = { EXPIRED_REASON, closeRoom, sweepRooms };
