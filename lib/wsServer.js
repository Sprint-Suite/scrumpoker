const { WebSocketServer, WebSocket } = require('ws');
const { v4: uuidv4 } = require('uuid');
const { getRoomState, touchRoom, findRoomByToken, isRoomExpired } = require('./roomState');
const { EXPIRED_REASON, closeRoom, sweepRooms } = require('./roomSweep');
const { startHeartbeat, trackSocket } = require('./heartbeat');
const { LIMITS, clientIp, createAdmission, createMessageBucket } = require('./wsLimits');
const {
  handleChangeRole,
  handleEndSession,
  handleLogin,
  handleParticipantExit,
  handleResetVotes,
  handleRevealVotes,
  handleStartNextRound,
  handleVote
} = require('./wsHandlers');
const { validateMessage } = require('../schemas/ws');

function isMessageEnvelope(parsed) {
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    && typeof parsed.type === 'string';
}

// Only a share token for a live room opens a socket; cookies are ignored.
function decideUpgrade({ url, rooms, now }) {
  const q = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
  const token = new URLSearchParams(q).get('token');
  const anonRoom = findRoomByToken(rooms, token);
  if (!anonRoom || isRoomExpired(rooms.get(anonRoom), now)) return { ok: false, status: 401 };
  return { ok: true, anonRoom, anonToken: token };
}

const REFUSAL_TEXT = { 401: 'Unauthorized', 429: 'Too Many Requests', 503: 'Service Unavailable' };

function refuseUpgrade(socket, status) {
  socket.write(`HTTP/1.1 ${status} ${REFUSAL_TEXT[status]}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function labelSocket(ws, decision) {
  ws.anonRoom = decision.anonRoom;
  ws.anonToken = decision.anonToken;
}

function sendToClient(ws, message) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function createWsServer({ server, rooms, logger = console, limits = {}, now = Date.now }) {
  const config = { ...LIMITS, ...limits };
  const admission = createAdmission({ limits: config, now });
  const sweepTimer = setInterval(() => admission.sweep(), config.sweepIntervalMs);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
  const participants = {};
  const socketsByRoom = new Map();
  const roomSockets = (roomName) => socketsByRoom.get(roomName) || [];
  let warnedUnforwarded = false;
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 64 * 1024
  });

  // The slot is released when the raw socket closes, upgraded or not.
  function admitUpgrade(req, socket) {
    const { ip, forwarded } = clientIp(req);
    if (!forwarded && ip === '127.0.0.1' && !warnedUnforwarded) {
      warnedUnforwarded = true;
      logger.warn('ws: loopback upgrade without X-Forwarded-For; per-IP limits see the proxy, not the client');
    }
    const admitted = admission.admit(ip);
    if (!admitted.ok) {
      logger.warn({ ip, status: admitted.status }, 'ws: upgrade refused by connection limits');
      refuseUpgrade(socket, admitted.status);
      return false;
    }
    socket.once('close', admitted.release);
    return true;
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const url = String(req.url || '');
    if (url !== '/ws' && !url.startsWith('/ws?')) {
      socket.destroy();
      return;
    }
    if (!admitUpgrade(req, socket)) return;
    const decision = decideUpgrade({ url, rooms, now: now() });
    if (!decision.ok) {
      refuseUpgrade(socket, decision.status);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      labelSocket(ws, decision);
      wss.emit('connection', ws, req);
    });
  });

  function sendToRoom(roomName, message) {
    const room = rooms.get(roomName);
    if (!room) return;

    room.users.forEach((id) => {
      const clientSocket = participants[id]?.ws;
      if (clientSocket?.readyState === WebSocket.OPEN) {
        sendToClient(clientSocket, message);
      }
    });
  }

  function sendRoomState(roomName) {
    // Count any broadcast as activity so live sessions are not swept.
    touchRoom(rooms, roomName, now());
    sendToRoom(roomName, getRoomState(rooms, participants, roomName));
  }

  const roomSweepTimer = setInterval(
    () => sweepRooms({ rooms, participants, sendToRoom, sendRoomState, now: now(), roomSockets }),
    config.roomSweepMs
  );
  if (typeof roomSweepTimer.unref === 'function') roomSweepTimer.unref();

  // Closes the sender's room if it is past its deadline; true when it did.
  function closeIfExpired(currentUser) {
    const room = currentUser && rooms.get(currentUser.roomName);
    if (!room || !isRoomExpired(room, now())) return false;
    closeRoom({ roomName: currentUser.roomName, rooms, participants, sendToRoom, reason: EXPIRED_REASON, roomSockets });
    return true;
  }

  function handleExit(userId) {
    const participant = participants[userId];
    if (participant && !closeIfExpired(participant)) {
      handleParticipantExit({ userId, participants, rooms, sendRoomState, now: now() });
    }
  }

  // Once tripped, the socket is never read again, even after its bucket refills.
  function closeFlooder(ws) {
    ws.limited = true;
    logger.warn({ userId: ws.userId }, 'ws: message rate exceeded, closing');
    ws.close(1008, 'Too many messages');
    const timer = setTimeout(() => ws.terminate(), config.floodTerminateMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  // Indexed so closing a room reaches sockets that never took a seat.
  function indexSocket(ws) {
    const set = socketsByRoom.get(ws.anonRoom) || new Set();
    socketsByRoom.set(ws.anonRoom, set);
    set.add(ws);
    ws.once('close', () => {
      set.delete(ws);
      if (!set.size && socketsByRoom.get(ws.anonRoom) === set) socketsByRoom.delete(ws.anonRoom);
    });
  }

  // ws.roomName is set only by a successful login.
  function armLoginDeadline(ws) {
    const timer = setTimeout(() => {
      if (!ws.roomName) ws.close(1008, 'Login timeout');
    }, config.loginDeadlineMs);
    if (typeof timer.unref === 'function') timer.unref();
    ws.once('close', () => clearTimeout(timer));
  }

  wss.on('connection', (ws, req) => {
    const userId = uuidv4();
    ws.userId = userId;
    trackSocket(ws);
    indexSocket(ws);
    armLoginDeadline(ws);
    const bucket = createMessageBucket({ capacity: config.bucketCapacity, refillPerSec: config.bucketRefillPerSec, now });

    sendToClient(ws, { type: 'yourId', payload: { id: userId } });

    ws.on('message', (message) => {
      if (ws.limited || ws.replaced) return;
      if (!bucket.take()) {
        closeFlooder(ws);
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(message);
      } catch {
        // The parse error quotes the frame, which can hold a hostKey; log only its size.
        logger.warn({ bytes: message.length }, 'ws: invalid JSON — message dropped');
        return;
      }

      if (!isMessageEnvelope(parsed)) {
        logger.warn({ kind: Array.isArray(parsed) ? 'array' : typeof parsed }, 'ws: malformed message envelope — dropped');
        return;
      }

      const { type } = parsed;

      // Unknown types fall through to the default: case, which replies with an error.
      const validation = validateMessage(type, parsed.payload);
      if (!validation.ok && validation.error?.message !== 'unknown_message_type') {
        logger.warn({ err: validation.error, type }, 'invalid ws payload');
        return;
      }
      // Handlers see only the validated payload, so keys the schema strips never reach them.
      const payload = validation.data;

      const currentUser = participants[userId];
      if (closeIfExpired(currentUser)) return;

      switch (type) {
        case 'login': {
          handleLogin({
            ws,
            userId,
            payload,
            rooms,
            participants,
            sendToClient,
            sendRoomState,
            now: now()
          });
          break;
        }

        case 'vote':
          handleVote({ ws, currentUser, payload, rooms, sendToClient, sendRoomState });
          break;

        case 'revealVotes':
          handleRevealVotes({ ws, currentUser, rooms, sendToClient, sendRoomState });
          break;

        case 'resetVotes':
          handleResetVotes({ ws, currentUser, participants, rooms, sendToClient, sendRoomState });
          break;

        case 'endSession':
          handleEndSession({ ws, currentUser, participants, rooms, sendToClient, sendToRoom, roomSockets });
          break;

        case 'startNextRound':
          handleStartNextRound({ ws, currentUser, participants, rooms, sendToClient, sendRoomState });
          break;

        case 'changeRole':
          handleChangeRole({ ws, currentUser, payload, participants, rooms, sendToClient, sendRoomState, now: now() });
          break;

        case 'logout':
          handleExit(userId);
          ws.close(1000);
          break;

        default:
          sendToClient(ws, { type: 'error', payload: { message: `Unknown type: ${type}` } });
      }
    });

    ws.on('close', () => {
      handleExit(userId);
    });

    ws.on('error', (error) => {
      logger.error(`WebSocket error for user ${userId}:`, error);
      handleExit(userId);
    });
  });

  const stopHeartbeat = startHeartbeat({ wss, participants, rooms });

  return {
    participants,
    sendRoomState,
    sendToClient,
    sendToRoom,
    stopHeartbeat,
    stop: () => {
      stopHeartbeat();
      clearInterval(sweepTimer);
      clearInterval(roomSweepTimer);
    },
    limitStats: admission.stats,
    wss
  };
}

module.exports = {
  createWsServer,
  sendToClient,
  decideUpgrade
};
