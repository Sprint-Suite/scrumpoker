const test = require('node:test');
const assert = require('node:assert/strict');
const { BUCKET_MS, createCountMinSketch, createOverflowLimiter, randomSeeds } = require('../lib/overflowLimiter');

const MIN = 60 * 1000;
const T0 = 1000 * BUCKET_MS;
const SEEDS = [0x811c9dc5, 0x9747b28c, 0x5bd1e995, 0x27d4eb2f];

test('one key is refused after its per-client limit; other keys are not', () => {
  const t = T0;
  const limiter = createOverflowLimiter({ seeds: SEEDS, now: () => t, perClient: 10 });
  for (let i = 0; i < 10; i++) assert.equal(limiter.tryRecord('9.9.9.9'), 'ok');
  assert.equal(limiter.tryRecord('9.9.9.9'), 'limited');
  assert.equal(limiter.tryRecord('9.9.9.8'), 'ok');
});

test('an attempt at minute 29 still counts at minute 60 and is released by minute 90', () => {
  let t = T0 + 29 * MIN;
  const limiter = createOverflowLimiter({ seeds: SEEDS, now: () => t, perClient: 10 });
  for (let i = 0; i < 10; i++) limiter.tryRecord('9.9.9.9');
  t = T0 + 60 * MIN;
  assert.equal(limiter.tryRecord('9.9.9.9'), 'limited');
  t = T0 + 89 * MIN;
  assert.equal(limiter.tryRecord('9.9.9.9'), 'limited');
  t = T0 + 90 * MIN;
  assert.equal(limiter.tryRecord('9.9.9.9'), 'ok');
});

test('the aggregate allows 300 untracked attempts per rolling hour, then capacity', () => {
  let t = T0;
  const limiter = createOverflowLimiter({ seeds: SEEDS, now: () => t, perClient: 10 });
  for (let i = 0; i < 300; i++) assert.equal(limiter.tryRecord(`10.0.${i >> 8}.${i & 255}`), 'ok');
  assert.equal(limiter.tryRecord('10.9.9.9'), 'capacity');
  t += 60 * MIN - 1;
  assert.equal(limiter.tryRecord('10.9.9.9'), 'capacity');
  t += 1;
  assert.equal(limiter.tryRecord('10.9.9.9'), 'ok');
});

test('a refused attempt is not recorded', () => {
  const t = T0;
  const limiter = createOverflowLimiter({ seeds: SEEDS, now: () => t, perClient: 2, perHour: 2 });
  limiter.tryRecord('a');
  limiter.tryRecord('b');
  assert.equal(limiter.tryRecord('c'), 'capacity');
  assert.equal(limiter.estimate('c'), 0);
});

test('estimate reports the count for seeding the exact log', () => {
  const t = T0;
  const limiter = createOverflowLimiter({ seeds: SEEDS, now: () => t, perClient: 10 });
  for (let i = 0; i < 4; i++) limiter.tryRecord('2001:db8::/64');
  assert.equal(limiter.estimate('2001:db8::/64'), 4);
  assert.equal(limiter.estimate('2001:db8:1::/64'), 0);
});

test('sketch counters saturate rather than wrap', () => {
  const t = T0;
  const sketch = createCountMinSketch(() => t, SEEDS);
  for (let i = 0; i < 65540; i++) sketch.add('k');
  assert.equal(sketch.estimate('k'), 65535);
});

test('windowId changes every 30 minutes', () => {
  let t = T0;
  const limiter = createOverflowLimiter({ seeds: SEEDS, now: () => t, perClient: 10 });
  const first = limiter.windowId();
  t += BUCKET_MS - 1;
  assert.equal(limiter.windowId(), first);
  t += 1;
  assert.notEqual(limiter.windowId(), first);
});

test('randomSeeds gives four 32-bit seeds that differ between calls', () => {
  const a = randomSeeds();
  const b = randomSeeds();
  assert.equal(a.length, 4);
  for (const s of a) assert.ok(Number.isInteger(s) && s >= 0 && s <= 0xffffffff);
  assert.notDeepEqual(a, b);
});

test('injected seeds decide which keys share cells', () => {
  const t = T0;
  // With one seed in every row, a single-row collision is a full collision.
  const sketch = createCountMinSketch(() => t, [7, 7, 7, 7]);
  sketch.add('a');
  let collider = null;
  for (let i = 0; i < 50000 && !collider; i++) if (sketch.estimate(`k${i}`) > 0) collider = `k${i}`;
  assert.ok(collider, 'some key collides with "a" under identical row seeds');
  const other = createCountMinSketch(() => t, [1, 2, 3, 4]);
  other.add('a');
  assert.equal(other.estimate(collider), 0);
});
