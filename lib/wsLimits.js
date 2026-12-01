const { isIP, isIPv4, isIPv6 } = require('node:net');

// Sized for teams of ~15 with generous headroom: an office behind one NAT with
// two tabs each stays well under perIp, and a restart's reconnect wave under the
// attempt window.
const LIMITS = {
  perIp: 40,
  global: 400,
  attemptsPerWindow: 60,
  attemptWindowMs: 10 * 1000,
  maxTrackedIps: 10000,
  bucketCapacity: 20,
  bucketRefillPerSec: 5,
  floodTerminateMs: 2 * 1000,
  sweepIntervalMs: 10 * 1000,
  roomSweepMs: 5000,
  loginDeadlineMs: 10 * 1000
};

const LOOPBACK = new Set(['127.0.0.1', '::1']);

function normalizeIp(value) {
  const ip = String(value || '').trim();
  const unmapped = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return isIP(unmapped) ? unmapped : null;
}

// The proxy on the box appends the real client to X-Forwarded-For. Anything a
// remote peer sends in that header is ignored.
function clientIp(req) {
  const peer = normalizeIp(req.socket?.remoteAddress) || 'unknown';
  const header = req.headers?.['x-forwarded-for'];
  if (!LOOPBACK.has(peer) || typeof header !== 'string') return { ip: peer, forwarded: false };
  const forwarded = normalizeIp(header.split(',').pop());
  return forwarded ? { ip: forwarded, forwarded: true } : { ip: peer, forwarded: false };
}

// Expands an IPv6 address (no zone id) to its eight 16-bit groups.
function hextets(ip) {
  const dotted = ip.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  let text = ip;
  if (dotted) {
    const [a, b, c, d] = dotted[2].split('.').map(Number);
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const parse = (part) => (part ? part.split(':').map((x) => parseInt(x, 16)) : []);
  const [head, tail] = text.split('::');
  const left = parse(head);
  if (tail === undefined) return left;
  const right = parse(tail);
  return [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
}

// The client a limit counts: an IPv4 address (v4-mapped included), or an
// IPv6 /64, since one host commonly holds a whole /64. Non-IPs pass through.
function ipKey(value) {
  const ip = String(value).split('%')[0];
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return value;
  const h = hextets(ip);
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    return [h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255].join('.');
  }
  return `${h.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}

function createAdmission({ limits = LIMITS, now = Date.now } = {}) {
  const openByIp = new Map();
  const attemptsByIp = new Map();
  let open = 0;

  function recentAttempts(ip) {
    const cutoff = now() - limits.attemptWindowMs;
    const log = (attemptsByIp.get(ip) || []).filter((t) => t > cutoff);
    if (log.length) attemptsByIp.set(ip, log);
    else attemptsByIp.delete(ip);
    return log;
  }

  function refusal(ip) {
    if (!attemptsByIp.has(ip) && attemptsByIp.size >= limits.maxTrackedIps) return 429;
    if (recentAttempts(ip).length >= limits.attemptsPerWindow) return 429;
    if (open >= limits.global) return 503;
    if ((openByIp.get(ip) || 0) >= limits.perIp) return 429;
    return null;
  }

  function admit(address) {
    const ip = ipKey(address);
    const status = refusal(ip);
    if (status) return { ok: false, status };

    attemptsByIp.set(ip, [...(attemptsByIp.get(ip) || []), now()]);
    openByIp.set(ip, (openByIp.get(ip) || 0) + 1);
    open += 1;

    let released = false;
    function release() {
      if (released) return;
      released = true;
      open -= 1;
      const left = openByIp.get(ip) - 1;
      if (left > 0) openByIp.set(ip, left);
      else openByIp.delete(ip);
    }
    return { ok: true, release };
  }

  function sweep() {
    for (const ip of [...attemptsByIp.keys()]) recentAttempts(ip);
  }

  function stats() {
    return { open, ipsWithOpenSockets: openByIp.size, trackedIps: attemptsByIp.size };
  }

  return { admit, sweep, stats };
}

function createMessageBucket({ capacity, refillPerSec, now = Date.now }) {
  let tokens = capacity;
  let last = now();

  function take() {
    const t = now();
    tokens = Math.min(capacity, tokens + ((t - last) / 1000) * refillPerSec);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  }

  return { take };
}

module.exports = {
  LIMITS,
  clientIp,
  ipKey,
  createAdmission,
  createMessageBucket
};
