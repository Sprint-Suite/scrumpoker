// server.js
const path = require('path');
const { getBuildInfo } = require('./lib/buildInfo');
const { createHttpApp } = require('./lib/httpApp');
const { createRoomHandler, readPerIpPerHour } = require('./lib/roomCreation');
const { createTurnstileVerifier, readTurnstileConfig } = require('./lib/turnstile');
const { createWsServer } = require('./lib/wsServer');
const { logger } = require('./lib/logger');
const { makeRequestLogger } = require('./middleware/requestLogger');
const { makeErrorHandler } = require('./middleware/errorHandler');

const rooms = new Map();

const PORT = process.env.PORT || 3005;
const publicDir = path.join(__dirname, 'public');

const turnstile = readTurnstileConfig(process.env);
const verify = createTurnstileVerifier({ secret: turnstile.secret, expectedHostname: turnstile.expectedHostname });

const app = createHttpApp({
  publicDir,
  createRoom: createRoomHandler({ rooms, verify, perIpPerHour: readPerIpPerHour(process.env) }),
  turnstileSiteKey: turnstile.siteKey,
  buildInfo: getBuildInfo(__dirname),
  getRoomCount: () => rooms.size,
  requestLogger: makeRequestLogger(logger),
  errorHandler: makeErrorHandler({ logger, nodeEnv: process.env.NODE_ENV }),
});

const server = app.listen(PORT, '127.0.0.1', () => {
  logger.info({ port: Number(PORT) }, 'poker listening');
});
server.on('request', (_req, res) => {
  if (!res.headersSent) {
    res.removeHeader('Server');
  }
});

createWsServer({ server, rooms, logger });
