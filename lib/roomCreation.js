const { z } = require('zod');
const { addRoom } = require('./roomState');
const { LIMITS, ipKey } = require('./wsLimits');
const { logger: defaultLogger } = require('./logger');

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
// sweepEveryMs. Past maxTrackedIps a new key is not recorded ('full').
function createAttemptLog(now, { maxTrackedIps = LIMITS.maxTrackedIps, sweepEveryMs = 60 * 1000 } = {}) {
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
      const stamps = freshStamps(byIp, ip, now());
      if (!stamps.length && byIp.size >= maxTrackedIps) return 'full';
      if (stamps.length >= limit) return 'limited';
      stamps.push(now());
      byIp.set(ip, stamps);
      return 'ok';
    },
    trackedIps: () => byIp.size,
    sweptAt: () => lastSweep,
  };
}

// At the tracked-key cap a new client skips per-IP accounting rather than
// being locked out; Turnstile and the global room cap still apply.
function warnOncePerSweep(attempts, logger) {
  let warnedAt = null;
  return () => {
    if (warnedAt === attempts.sweptAt()) return;
    warnedAt = attempts.sweptAt();
    logger.warn('rooms: tracked-IP cap reached; new clients skip per-IP accounting');
  };
}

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
  const attempts = createAttemptLog(now, { maxTrackedIps });
  const warnFull = warnOncePerSweep(attempts, logger);
  return async function handleCreateRoom(req, res) {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
    const recorded = attempts.tryRecord(ipKey(req.ip), perIpPerHour);
    if (recorded === 'limited') return res.status(429).json({ error: 'rate_limited' });
    if (recorded === 'full') warnFull();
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
