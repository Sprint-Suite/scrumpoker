const { z } = require('zod');
const { addRoom } = require('./roomState');
const { LIMITS, ipKey } = require('./wsLimits');
const { logger: defaultLogger } = require('./logger');
const { createOverflowLimiter } = require('./overflowLimiter');

const HOUR_MS = 60 * 60 * 1000;

const bodySchema = z.object({
  roomName: z.string().trim().min(1).max(200),
  turnstileToken: z.string().min(1).max(2048),
});

// Drops an IP's attempts older than an hour; returns those left.
function freshStamps(byIp, ip, now) {
  const cutoff = now - HOUR_MS;
  const stamps = (byIp.get(ip) || []).filter((t) => t > cutoff);
  if (stamps.length) byIp.set(ip, stamps);
  else byIp.delete(ip);
  return stamps;
}

// Each request prunes only its own key; the rest are swept at most once per
// sweepEveryMs. Past maxTrackedIps a new key is not recorded ('full'). A key
// entering the log starts with seed(ip) attempts, stamped now.
function createAttemptLog(now, { maxTrackedIps = LIMITS.maxTrackedIps, sweepEveryMs = 60 * 1000, seed = () => 0 } = {}) {
  const byIp = new Map();
  let lastSweep = now();

  function maybeSweep() {
    if (now() - lastSweep < sweepEveryMs) return;
    lastSweep = now();
    for (const ip of [...byIp.keys()]) freshStamps(byIp, ip, lastSweep);
  }

  return {
    // Returns 'ok' after recording, 'limited' at the per-IP limit, 'full' for a new IP past the cap.
    tryRecord(ip, limit) {
      maybeSweep();
      let stamps = freshStamps(byIp, ip, now());
      if (!stamps.length && byIp.size >= maxTrackedIps) return 'full';
      if (!stamps.length) stamps = new Array(Math.min(seed(ip), limit)).fill(now());
      if (stamps.length >= limit) return 'limited';
      stamps.push(now());
      byIp.set(ip, stamps);
      return 'ok';
    },
    trackedIps: () => byIp.size,
  };
}

// Keeps the highest window warned for: the wall clock can step back across a boundary.
function warnOncePerWindow(overflow, logger) {
  let warnedFor = -Infinity;
  return () => {
    const current = overflow.windowId();
    if (current <= warnedFor) return;
    warnedFor = current;
    logger.warn('rooms: tracked-IP cap reached; new clients use overflow accounting');
  };
}

// Tracked clients are counted exactly. Past the tracked-key cap, new clients
// share bounded overflow accounting; a client moving from overflow into the
// exact log carries its overflow estimate with it.
function createAdmitter({ now, perIpPerHour, maxTrackedIps, logger }) {
  const overflow = createOverflowLimiter({ now, perClient: perIpPerHour });
  const attempts = createAttemptLog(now, { maxTrackedIps, seed: overflow.estimate });
  const warnOverflow = warnOncePerWindow(overflow, logger);
  return (key) => {
    const recorded = attempts.tryRecord(key, perIpPerHour);
    if (recorded !== 'full') return recorded;
    warnOverflow();
    return overflow.tryRecord(key);
  };
}

const REFUSALS = {
  limited: [429, { error: 'rate_limited' }],
  capacity: [503, { error: 'capacity' }],
};

function readPerIpPerHour(env) {
  const raw = env.ROOM_CREATE_PER_IP_PER_HOUR;
  if (raw === undefined || raw === '') return 10;
  const value = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || value > 10000) {
    throw new Error('ROOM_CREATE_PER_IP_PER_HOUR must be an integer from 1 to 10000');
  }
  return value;
}

function createRoomHandler({
  rooms, verify, now = Date.now, perIpPerHour = 10, maxRooms = 500, maxTrackedIps, logger = defaultLogger,
}) {
  const admit = createAdmitter({ now, perIpPerHour, maxTrackedIps, logger });
  return async function handleCreateRoom(req, res) {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
    const refusal = REFUSALS[admit(ipKey(req.ip))];
    if (refusal) return res.status(refusal[0]).json(refusal[1]);
    const result = await verify(parsed.data.turnstileToken, req.ip);
    if (!result.ok) {
      return result.reason === 'unavailable'
        ? res.status(503).json({ error: 'verify_unavailable' })
        : res.status(403).json({ error: 'verify_failed' });
    }
    if (rooms.size >= maxRooms) return res.status(503).json({ error: 'capacity' });
    const { room } = addRoom(rooms, parsed.data.roomName, now());
    return res.status(201).json({ shareToken: room.shareToken, hostKey: room.hostKey });
  };
}

module.exports = { createAttemptLog, createRoomHandler, readPerIpPerHour };
