const path = require('path');
const express = require('express');
const { makeSecurityHeaders, DEFAULT_CSP } = require('../middleware/securityHeaders');

const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

// Extends the shared default: WebSocket connect-src, the Turnstile widget, self-hosted fonts.
const POKER_CSP = DEFAULT_CSP
  .replace("connect-src 'self'", "connect-src 'self' wss: ws:")
  .replace("script-src 'self'", `script-src 'self' ${TURNSTILE_ORIGIN}`)
  + `; frame-src ${TURNSTILE_ORIGIN}; font-src 'self' data:; upgrade-insecure-requests`;

// makeSecurityHeaders middleware configured for poker (WS CSP + shared 6 headers).
const securityHeadersMiddleware = makeSecurityHeaders({ contentSecurityPolicy: POKER_CSP });

// Additional hardening headers layered on top of the shared set.
const EXTRA_HEADERS = [
  ['Cross-Origin-Opener-Policy', 'same-origin'],
  ['Cross-Origin-Resource-Policy', 'same-origin'],
  ['Origin-Agent-Cluster', '?1'],
  ['X-DNS-Prefetch-Control', 'off'],
  ['X-Permitted-Cross-Domain-Policies', 'none'],
];

// The share token only ever appears in room-page URLs, so every response
// sends no Referer except the splash, where Turnstile needs the origin.
const SPLASH_PATHS = new Set(['/', '/index', '/index.html']);

function referrerPolicyFor(req) {
  return req && SPLASH_PATHS.has(req.path) ? 'strict-origin-when-cross-origin' : 'no-referrer';
}

function setNoCacheHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
}

// Apply the full poker security header set directly to a res object (used for
// static file callbacks where there is no next(); the shared middleware is used
// for the request pipeline).
function applySecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', POKER_CSP);
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', referrerPolicyFor(res.req));
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=(), payment=()');
  for (const [name, value] of EXTRA_HEADERS) res.setHeader(name, value);
  res.removeHeader('X-Powered-By');
  res.removeHeader('Server');
}

function sendStaticFile(res, filePath) {
  applySecurityHeaders(res);
  setNoCacheHeaders(res);
  res.sendFile(filePath, {
    lastModified: false,
    cacheControl: false,
    acceptRanges: false
  });
}

// Body-parser errors carry the raw body; answer them here so it is never logged or echoed.
function bodyErrorHandler(err, _req, res, next) {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_request' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'payload_too_large' });
  return next(err);
}

function sendStaticDir(publicDir) {
  return express.static(publicDir, {
    dotfiles: 'ignore', index: false, extensions: ['html'], redirect: false,
    etag: false, lastModified: false, cacheControl: false, acceptRanges: false,
    setHeaders: (res) => { applySecurityHeaders(res); setNoCacheHeaders(res); }
  });
}

function healthRoute(buildInfo, getRoomCount) {
  return (_req, res) => {
    res.status(200).json({
      status: 'ok',
      version: buildInfo.version || 'unknown',
      commit: buildInfo.commit || 'unknown',
      uptime: process.uptime(),
      rooms: getRoomCount()
    });
  };
}

function applyBaseMiddleware(app, requestLogger) {
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.set('etag', false);
  // Structured request logging — must be first so every route gets a req.log.
  if (requestLogger) app.use(requestLogger);
  app.use(securityHeadersMiddleware);
  app.use((req, res, next) => {
    for (const [name, value] of EXTRA_HEADERS) res.setHeader(name, value);
    res.setHeader('Referrer-Policy', referrerPolicyFor(req));
    res.removeHeader('X-Powered-By');
    res.removeHeader('Server');
    setNoCacheHeaders(res);
    next();
  });
}

function createHttpApp({ publicDir, createRoom, turnstileSiteKey, getRoomCount, buildInfo = {}, requestLogger, errorHandler }) {
  const app = express();
  applyBaseMiddleware(app, requestLogger);
  app.use(express.json({ limit: '8kb' }));

  // Old Suite launch links land on the splash.
  app.get('/auth/launch', (_req, res) => res.redirect(302, '/'));
  app.post('/api/rooms', createRoom);
  app.get('/api/config', (_req, res) => res.json({ turnstileSiteKey }));

  // The licence lives on the Hub; in-app it opens as a popup (js/licence-modal.js).
  app.get(['/license', '/licence', '/license.html'], (_req, res) => {
    res.redirect(301, 'https://sprintsuite.uk/license');
  });

  app.use('/', sendStaticDir(publicDir));
  app.get('/', (_req, res) => sendStaticFile(res, path.join(publicDir, 'index.html')));

  app.get('/health', healthRoute(buildInfo, getRoomCount));

  app.use(bodyErrorHandler);
  // Central error handler — must be last, after all routes.
  if (errorHandler) app.use(errorHandler);

  return app;
}

module.exports = {
  applySecurityHeaders,
  createHttpApp,
  setNoCacheHeaders
};
