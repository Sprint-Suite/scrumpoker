const { z } = require('zod');
const { addRoom } = require('./roomState');

const HOUR_MS = 60 * 60 * 1000;

const bodySchema = z.object({
  roomName: z.string().trim().min(1).max(200),
  turnstileToken: z.string().min(1).max(2048),
});

function createAttemptLog(now) {
  const byIp = new Map();
  function prune() {
    const cutoff = now() - HOUR_MS;
    for (const [ip, stamps] of byIp) {
      const fresh = stamps.filter((t) => t > cutoff);
      if (fresh.length) byIp.set(ip, fresh);
      else byIp.delete(ip);
    }
  }
  return {
    // Counts attempts in the window; records a new one only when under the limit.
    tryRecord(ip, limit) {
      prune();
      const stamps = byIp.get(ip) || [];
      if (stamps.length >= limit) return false;
      stamps.push(now());
      byIp.set(ip, stamps);
      return true;
    },
  };
}

function createRoomHandler({ rooms, verify, now = Date.now, perIpPerHour = 10, maxRooms = 500 }) {
  const attempts = createAttemptLog(now);
  return async function handleCreateRoom(req, res) {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
    if (!attempts.tryRecord(req.ip, perIpPerHour)) {
      return res.status(429).json({ error: 'rate_limited' });
    }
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

module.exports = { createRoomHandler };
