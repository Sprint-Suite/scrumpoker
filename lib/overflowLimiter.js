const crypto = require('crypto');

// Room-creation accounting for clients that arrive while the exact per-client
// log is full. Memory is fixed: a count-min sketch for the per-client limit and
// a bounded timestamp list for the aggregate.
const BUCKET_MS = 30 * 60 * 1000;
const BUCKETS = 3;
const ROWS = 4;
const WIDTH = 4096;
const MAX_COUNT = 0xffff;
const HOUR_MS = 60 * 60 * 1000;

// Random per process, so nobody can precompute keys that collide in every row.
function randomSeeds() {
  return Array.from({ length: ROWS }, () => crypto.randomBytes(4).readUInt32LE(0));
}

function hash(text, seed) {
  let h = seed;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) % WIDTH;
}

// Three 30-minute buckets cover the whole last hour; an attempt counts for
// 60 to 90 minutes, never less.
function createCountMinSketch(now, seeds = randomSeeds()) {
  const counts = new Uint16Array(BUCKETS * ROWS * WIDTH);
  let epoch = Math.floor(now() / BUCKET_MS);

  function rotate() {
    const current = Math.floor(now() / BUCKET_MS);
    for (let e = Math.max(epoch + 1, current - BUCKETS + 1); e <= current; e++) {
      const start = (e % BUCKETS) * ROWS * WIDTH;
      counts.fill(0, start, start + ROWS * WIDTH);
    }
    epoch = Math.max(epoch, current);
  }

  const cells = (key) => seeds.map((seed, row) => row * WIDTH + hash(key, seed));

  return {
    add(key) {
      rotate();
      const base = (epoch % BUCKETS) * ROWS * WIDTH;
      for (const cell of cells(key)) counts[base + cell] = Math.min(MAX_COUNT, counts[base + cell] + 1);
    },
    estimate(key) {
      rotate();
      const sums = cells(key).map((cell) =>
        [0, 1, 2].reduce((sum, b) => sum + counts[b * ROWS * WIDTH + cell], 0));
      return Math.min(...sums);
    },
    windowId: () => Math.floor(now() / BUCKET_MS),
  };
}

// Returns 'ok' after recording, 'limited' for a client at its limit, or
// 'capacity' when the aggregate is spent. Refused attempts are not recorded.
function createOverflowLimiter({ now, perClient, perHour = 300, seeds }) {
  const sketch = createCountMinSketch(now, seeds);
  let stamps = [];
  return {
    tryRecord(key) {
      if (sketch.estimate(key) >= perClient) return 'limited';
      const cutoff = now() - HOUR_MS;
      stamps = stamps.filter((t) => t > cutoff);
      if (stamps.length >= perHour) return 'capacity';
      stamps.push(now());
      sketch.add(key);
      return 'ok';
    },
    estimate: sketch.estimate,
    windowId: sketch.windowId,
  };
}

module.exports = { BUCKET_MS, HOUR_MS, createCountMinSketch, createOverflowLimiter, randomSeeds };
