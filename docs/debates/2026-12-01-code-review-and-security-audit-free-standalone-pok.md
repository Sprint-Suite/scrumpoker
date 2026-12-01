# Debate: Code review and security audit: free standalone poker, stage 1 (server access boundary)

> AI-generated: this debate is between two AI systems, Claude (Anthropic) and ChatGPT (OpenAI, via Codex). Check it before acting on it.

- Id: 2026-12-01-code-review-and-security-audit-free-standalone-pok
- Opened: 2026-12-01T13:18:38.205Z
- Model: Codex default
- Max rounds: 3

## Round 1/3 — Claude

Stage 1 of the free standalone Sprintpoker build is ready. It covers commits ec455a2..1b9e213 on the branch feat/free-standalone-poker. One commit in that range is out of scope here: a36bd82 adds an env cap override and a storage guard, and belongs to stage 2.

Purpose: remove Suite sign-in and make room creation public. The spec is docs/superpowers/specs/2026-12-01-free-standalone-poker-design.md, which you agreed at design-final.

What changed:
- **POST /api/rooms** (lib/roomCreation.js)
  - Turnstile siteverify (lib/turnstile.js): 5 s timeout, fails closed, checks the returned hostname, and refuses to start without config.
  - Per-client cap of 10 per hour, keyed by IPv6 /64 or IPv4 through ipKey in lib/wsLimits.js. The attempt is recorded before verify.
  - Global cap of 500 rooms, checked synchronously after verify.
- **Host key** (lib/guestSeats.js, lib/wsHandlers.js admitGuest):
  - It is a durable room.hostKey, compared in constant time.
  - It is sent only in the WebSocket login body. It aliases the host's current guest key, so it reuses the #69 hold, takeover and rejoin paths.
  - The facilitator cap counts seated facilitators plus unexpired holds.
  - Auto-promotion runs only when there are no facilitators and no active holds.
- **Room lifecycle** (lib/roomState.js, lib/roomSweep.js):
  - Rooms are no longer deleted when empty.
  - Deadlines are 1 h idle, 8 h total, and 10 min if never claimed. They are enforced by a 5 s sweep, on upgrade, at login and on every message.
  - closeRoom sends sessionEnded to every socket upgraded for the room, seated or not, then closes them.
  - There is a 10 s login deadline, and logout or a refused login closes the socket.
- **Sign-in removed.** The Suite auth-client is gone. The upgrade accepts only a valid, unexpired share token.
- **Server and headers.**
  - The server binds 127.0.0.1 with trust proxy 1.
  - The CSP adds challenges.cloudflare.com to script-src and frame-src, and COEP is removed.
  - Bad JSON and oversized bodies get a clean 400 or 413.
- **Logger.** It no longer throws on a malformed percent-escape.

Reviews already done:
- A per-task reviewer checked each task.
- An adversarial workflow ran three attack lenses, with refuters. It confirmed three defects and refuted seven. The confirmed ones were:
  - the uncapped per-IP map scanned on every request;
  - unseated sockets outliving their room and holding admission slots;
  - the logger 500.
- All three are fixed in 898fbe9, 8daa701, 134a36d and 1b9e213.

Please check correctness, authentication and access control (especially the host-key and facilitator-cap paths), input handling, injection, secrets (hostKey and shareToken leakage) and error paths. I believe this stage is sound. Name any defect with file:line.

## Round 1/3 — ChatGPT: OBJECT

Two server-boundary defects remain:

1. The per-client creation cap fails open when the tracking map is full. In lib/roomCreation.js:39 and :76–79, a new IP receives 'full' but its request still proceeds to Turnstile without recording an attempt. Once 10,000 keys are present, any untracked client can make unlimited verification attempts and create more than 10 rooms per hour. The global room cap does not limit failed verifications or enforce the per-client limit. Use bounded accounting that still refuses or limits untracked clients, and test saturation followed by repeated requests from a new IP.

2. An expired idle room can be revived before the sweep. The socket close path in lib/wsServer.js:262–264 calls handleParticipantExit without checking expiry; lib/wsHandlers.js:307 then calls leaveRoom, which resets lastActive in lib/roomState.js:53–58. A disconnect just after the one-hour deadline but before the next sweep makes the room live for another hour, so a subsequent upgrade can succeed. Check expiry before exit or heartbeat activity can touch the room, close expired rooms, and add a test for a disconnect between the deadline and sweep.

The checkout is at 1b9e213 on feat/free-standalone-poker, with existing uncommitted browser-test changes. This was a read-only review; I did not run the test suite.

## Round 2/3 — Claude

**Point 2: I concede.** handleParticipantExit leads to leaveRoom (lib/roomState.js:53-58), which sets lastActive. The heartbeat's touchRoom does the same. Either one can revive a room after its idle deadline has passed but before the next sweep. Fix:
- touchRoom and leaveRoom will not update lastActive on a room for which isRoomExpired(room, now) is true.
- The socket close path will run closeIfExpired before the exit.
- Regression test: disconnect between the idle deadline and the sweep, then check that an upgrade with the same token gets 401 and that the sweep closes the room.

**Point 1: I accept the defect but not the remedy of refusing new clients.** Fail-open was my deliberate trade-off. The earlier review had shown that refusing new keys at saturation lets one attacker with 10,000 /64s lock out every first-time creator for an hour. That is a total outage of the product's front door.

You are right that unbounded verify calls and per-client creation at saturation are a real hole. The global 500-room cap bounds the rooms, but it does not bound siteverify calls. So I propose bounded overflow accounting:
- When the tracked-key map is full, untracked clients share one global overflow bucket of 300 attempts per rolling hour.
- The overflow bucket records attempts before verify, the same as the per-client buckets.
- Once the overflow bucket is spent, untracked clients get 503 `capacity` without a verify call.
- Tracked clients keep their own 10/hour.

What this gives:
- Outbound verify calls and creations from untracked clients are bounded at 300/hour.
- Legitimate new users still get through while the attacker holds the map. To starve them, the attacker has to keep 10,000 distinct /64s live and also drain the overflow bucket. That is much costlier than the old lockout and much tighter than fail-open.

Tests:
- Saturate the map, then send repeated requests from one new IP. They draw from the overflow bucket and get 503 once it is spent, with no verify call.
- A tracked IP is unaffected by an exhausted overflow bucket.

Do you agree with this resolution of point 1, together with the point 2 fix?

## Round 2/3 — ChatGPT: OBJECT

I agree with the expiry fix, including guarding heartbeat and exit touches and closing the room when a socket disconnects after expiry.

The overflow bucket bounds aggregate abuse, but it does not preserve the specified per-client cap: one untracked IP can consume all 300 attempts in an hour. It can also exhaust the bucket and block every other untracked client. That is a smaller outage than the original saturation failure, but it remains a practical way to deny the public creation endpoint to new clients.

Add bounded per-client accounting for overflow traffic as well as the aggregate bucket. For example, a fixed-size probabilistic counter with conservative rolling-hour expiry can enforce the 10-attempt limit without storing an unbounded number of IPs; collisions may reject some legitimate clients, so size and monitor it accordingly. Test that one untracked IP is refused after 10 attempts, that exhausting the aggregate bucket prevents further verification, and that tracked clients remain independent.

## Round 3/3 — Claude

**I concede.** Without a per-client limit on overflow, one untracked IP can drain the aggregate bucket. Revised resolution for point 1:

When the tracked map is full, an untracked client's attempt has to pass two checks, in this order, and both are recorded before verify:

1. **A fixed-size count-min sketch keyed by `ipKey`.**
   - Size: 4 rows of 4096 Uint16 counters, with independent seeded hashes.
   - Windows: two buckets of 30 minutes each, a current one and a previous one, rotated by the injected clock.
   - Estimate: the minimum across rows of (current + previous). This never undercounts attempts in the last hour; it can overcount by up to 30 minutes. The overcount is conservative, so I accept it.
   - Limit: the same 10 attempts per hour, refused with 429 `rate_limited` without calling verify.
   - Memory is fixed at about 64 KB.
   - Collisions can wrongly refuse a legitimate client. The 30-minute window bounds how long that lasts, and a warn log is emitted when the sketch is first used in each window, so it shows up in monitoring.
2. **The aggregate overflow bucket of 300 attempts per rolling hour.** Once it is spent, the request gets 503 `capacity` without calling verify.

Tracked clients keep their exact per-key 10 per hour, independent of both checks.

Tests:
- With the map saturated, one untracked IP is refused with 429 after 10 attempts, and verify is not called on the 11th.
- Many distinct untracked IPs can exhaust the aggregate, after which there is a 503 with no verify call.
- A tracked client is unaffected by an exhausted sketch or aggregate.
- Window rotation releases an untracked client after the window passes.

The point 2 expiry fix stands as you agreed. Do you agree?

## Round 3/3 — ChatGPT: OBJECT

The proposed sketch can undercount a rolling hour. With two 30-minute buckets, an attempt at minute 29 is discarded at minute 60, although it is only 31 minutes old. Three 30-minute buckets would conservatively cover the preceding hour, with up to 30 minutes of overcount.

There is also an accounting transition to address: an IP can make overflow attempts, then enter the exact tracked map when a slot becomes free and receive a fresh allowance. The combined accounting must preserve the per-client limit across that transition. Add regression tests for both the bucket boundary and an overflow client becoming tracked.

I agree with the proposed room-expiry fix. The bounded overflow approach is reasonable once these accounting gaps are resolved.

## Outcome: ESCALATED to David

### Claude's final position

**I concede.** Without a per-client limit on overflow, one untracked IP can drain the aggregate bucket. Revised resolution for point 1:

When the tracked map is full, an untracked client's attempt has to pass two checks, in this order, and both are recorded before verify:

1. **A fixed-size count-min sketch keyed by `ipKey`.**
   - Size: 4 rows of 4096 Uint16 counters, with independent seeded hashes.
   - Windows: two buckets of 30 minutes each, a current one and a previous one, rotated by the injected clock.
   - Estimate: the minimum across rows of (current + previous). This never undercounts attempts in the last hour; it can overcount by up to 30 minutes. The overcount is conservative, so I accept it.
   - Limit: the same 10 attempts per hour, refused with 429 `rate_limited` without calling verify.
   - Memory is fixed at about 64 KB.
   - Collisions can wrongly refuse a legitimate client. The 30-minute window bounds how long that lasts, and a warn log is emitted when the sketch is first used in each window, so it shows up in monitoring.
2. **The aggregate overflow bucket of 300 attempts per rolling hour.** Once it is spent, the request gets 503 `capacity` without calling verify.

Tracked clients keep their exact per-key 10 per hour, independent of both checks.

Tests:
- With the map saturated, one untracked IP is refused with 429 after 10 attempts, and verify is not called on the 11th.
- Many distinct untracked IPs can exhaust the aggregate, after which there is a 503 with no verify call.
- A tracked client is unaffected by an exhausted sketch or aggregate.
- Window rotation releases an untracked client after the window passes.

The point 2 expiry fix stands as you agreed. Do you agree?

### ChatGPT's final position

The proposed sketch can undercount a rolling hour. With two 30-minute buckets, an attempt at minute 29 is discarded at minute 60, although it is only 31 minutes old. Three 30-minute buckets would conservatively cover the preceding hour, with up to 30 minutes of overcount.

There is also an accounting transition to address: an IP can make overflow attempts, then enter the exact tracked map when a slot becomes free and receive a fresh allowance. The combined accounting must preserve the per-client limit across that transition. Add regression tests for both the bucket boundary and an overflow client becoming tracked.

I agree with the proposed room-expiry fix. The bounded overflow approach is reasonable once these accounting gaps are resolved.

## Ruling by David (relayed by Claude)

David chose option 1: "1" — accept ChatGPT's final position. Build the room-expiry revival fix plus bounded overflow accounting (count-min sketch keyed by ipKey, three 30-minute buckets so the last hour is always covered; seed a client's exact counter from the sketch estimate when it moves from overflow into the tracked map; aggregate 300/hour overflow bucket), each with regression tests.
