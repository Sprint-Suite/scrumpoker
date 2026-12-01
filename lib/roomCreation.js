const { z } = require('zod');
const { addRoom } = require('./roomState');
const { LIMITS } = require('./wsLimits');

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

// Each request prunes only its own IP; the rest are swept at most once per
// sweepEveryMs. Past maxTrackedIps, new IPs are refused.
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
  };
}

const REFUSALS = {
  limited: [429, 'rate_limited'],
  full: [503, 'capacity'],
};

function readPerIpPerHour(env) {
  const raw = env.ROOM_CREATE_PER_IP_PER_HOUR;
  if (raw === undefined || raw === '') return 10;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error('ROOM_CREATE_PER_IP_PER_HOUR must be a positive integer');
  return Number(raw);
}

function createRoomHandler({ rooms, verify, now = Date.now, perIpPerHour = 10, maxRooms = 500, maxTrackedIps }) {
  const attempts = createAttemptLog(now, { maxTrackedIps });
  return async function handleCreateRoom(req, res) {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
    const refusal = REFUSALS[attempts.tryRecord(req.ip, perIpPerHour)];
    if (refusal) return res.status(refusal[0]).json({ error: refusal[1] });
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
