# Free standalone Sprintpoker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anyone can open sprintpoker.uk, tick a Turnstile box, create a room as Facilitator, share the invite link, and run poker without a Suite account.

**Architecture:**
- Room creation moves to HTTP: `POST /api/rooms` is gated by server-verified Turnstile and by caps. It returns `{ shareToken, hostKey }`.
- Every participant is a guest on the existing `/join?token=` page. The host is a guest whose durable `hostKey` maps to its current guest key, so the #69 hold, takeover and rejoin machinery serves the host unchanged.
- All Suite auth is removed. A single sweep in `wsServer` owns room expiry and the hold-expiry succession.

**Tech Stack:** Node 24, Express 5, `ws`, zod, `node:test`, Playwright 1.64.1, Cloudflare Turnstile.

**Spec:** `docs/superpowers/specs/2026-12-01-free-standalone-poker-design.md`. Debate: `docs/debates/2026-12-01-design-final-decouple-sprintpoker-from-sprint-suit.md`.

## Global Constraints

**Domain**
- Public origin is `https://sprintpoker.uk`. Turnstile's expected hostname defaults to `sprintpoker.uk`.

**Limits and timings**
- Room caps: 10 creations per IP per rolling hour (pending verifications count), and 500 open rooms globally.
- Room deadlines: 1 h idle, 8 h from creation, 10 min if never joined.
- Facilitator hold is `GUEST_HOLD_MS` = 120 000 ms, and the cap is `MAX_FACILITATORS` = 2. The cap counts seated facilitators plus unexpired holds.
- `siteverify` has a 5 000 ms timeout and fails closed. It requires `success === true` and a returned `hostname` equal to the expected one.

**Tokens and keys**
- `shareToken` and `hostKey` are 128-bit (`randomBytes(16).toString('hex')`).
- `hostKey` is compared with `crypto.timingSafeEqual`. It travels only in the WS `login` body: never in a URL, never in a log line.

**Input limits**
- Name is at most 80 chars, and room label 1–200 chars, as today.
- The body limit stays at `express.json({ limit: '8kb' })`.

**Server**
- The server binds to `127.0.0.1`. `trust proxy` stays `1`.

**Environment**
- New env: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `TURNSTILE_EXPECTED_HOSTNAME` (default `sprintpoker.uk`).
- Removed env: `HUB_BASE_URL`, `HUB_API_KEY`, `COOKIE_DOMAIN`, `APP_SESSIONS_DB`, `APP_NAME`.

**Process**
- Unit tests run via `npm test`, e2e via `npm run test:e2e`. Run both before claiming done.
- The CodingStandards profile is not wired in this repo. Hold new code to its thresholds anyway: functions ≤30 lines, cyclomatic ≤10, ≤4 params, files ≤400 lines.
- Read `[[guest-rejoin-key-invariants]]` (agent memory `guest-rejoin-key-invariants.md`) before editing `guestSeats.js` or `admitGuest`.

## Review Focus

1. **Host opens the room in a second tab while the first is live.** The second tab takes over and the first gets `replaced`, as with a guest. There must be no duplicate Facilitator. *Test: Task 2 `host key on a live host takes over the seat`.*
2. **The host's laptop sleeps for 5 minutes, then wakes.** The hold has expired and the longest-present guest was promoted. The host comes back as Facilitator if the cap allows, otherwise as Voter. *Test: Task 2 `host reclaim after hold expiry respects the cap`.*
3. **Double-click on "Create room".** This creates two rooms. That is acceptable, but the second request must still count against the per-IP cap. The client disables the button while the request is in flight. *Test: Task 7 e2e `create button is disabled while creating`.*
4. **Cloudflare is down or slow.** The splash page shows "Couldn't verify you're human — try again in a moment" and no room is created. *Test: Task 4 timeout → `unavailable`; Task 5 → 503 body `{ error: 'verify_unavailable' }`.*
5. **An invite link opened after the room expired.** The guest page shows the existing "This room has closed or the link is invalid." message, and does not hang. *Test: Task 3 `expired room is refused at login before the sweep runs`.*

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `lib/roomState.js` | modify | room shape, deadlines, `expireRooms`, facilitator normalisation counting holds |
| `lib/guestSeats.js` | modify | `activeHoldCount`, `pruneHolds`; host key resolve |
| `lib/wsHandlers.js` | modify | `admitGuest` host branch; cap counts holds; `admitMember` deleted |
| `lib/roomSweep.js` | create | periodic expiry and hold-expiry succession, closing sockets |
| `lib/turnstile.js` | create | `siteverify` client |
| `lib/roomCreation.js` | create | `POST /api/rooms` handler, per-IP and global caps |
| `lib/httpApp.js` | modify | routes, CSP/COEP, auth removed |
| `lib/wsServer.js` | modify | token-only upgrade, per-message expiry check, sweep wiring |
| `lib/upgradeAuth.js` | delete | — |
| `server.js` | modify | no auth-client, bind loopback, verifier wiring |
| `schemas/ws.js` | modify | login: drop role/room, add `hostKey` |
| `public/index.html` | replace | splash page |
| `public/js/splash.js` | create | create-room form |
| `public/js/app.js` | delete | — |
| `public/js/guestSession.js` | modify | host-key storage |
| `public/js/join.js` | modify | send `hostKey` on login |
| `tests/e2e/helpers/createRoom.js` | create | e2e: create a room through the splash page |
| `tests/e2e/helpers/_auth.js`, `seed.js` | delete | — |

---

### Task 1: Room lifecycle in `roomState`

**Files:**
- Modify: `lib/roomState.js`
- Test: `tests/room-state.test.js`

**Interfaces:**
- Produces:
  - Room deadlines:
    - `ROOM_IDLE_MS = 3_600_000`
    - `ROOM_MAX_LIFETIME_MS = 28_800_000`
    - `ROOM_UNCLAIMED_MS = 600_000`
  - `createRoom(now, displayName) → room`. Adds these fields: `createdAt`, `claimed: false`, `hostKey` (32 hex), `hostGuestKey: null`, `displayName`.
  - `addRoom(rooms, displayName, now) → { roomKey, room }`. `roomKey` is 32 hex random.
  - `isRoomExpired(room, now) → boolean`. True if any of the three deadlines has passed.
  - `expireRooms(rooms, now) → string[]`. Uses `isRoomExpired`. It no longer touches `participants` (Task 3 closes them).
  - `leaveRoom` no longer deletes an empty room.
  - `isEligibleFacilitator(room, participants, roomName, id)`: any participant in the room is eligible (the `authed` check is gone).
  - `normalizeFacilitators(rooms, participants, roomName, now = Date.now())`: auto-promotes only when `facilitatorIds` is empty **and** `activeHoldCount(room, now) === 0`. It promotes the longest-present participant, which is first in `room.users` insertion order.
- `DEFAULT_ROOM_EXPIRY_MS` is removed. Update its importers (`server.js` goes away in Task 6).

- [ ] **Step 1: Write the failing tests** in `tests/room-state.test.js`, replacing tests that assert delete-on-empty and authed-only eligibility:
  - `addRoom creates a room with 32-hex key, shareToken and hostKey, unclaimed`: assert all three match `/^[0-9a-f]{32}$/`, are distinct, and `room.claimed === false`.
  - `last participant leaving keeps the room`: `rooms.has(key)` stays true after `leaveRoom`.
  - `isRoomExpired`:
    - unclaimed at `createdAt + 600_000 + 1` → true;
    - claimed at `createdAt + 600_001` with recent `lastActive` → false;
    - claimed at `createdAt + 28_800_001` with recent activity → true;
    - claimed and idle at `lastActive + 3_600_001` → true.
  - `expireRooms removes only expired rooms and returns their keys`.
  - `normalizeFacilitators promotes the longest-present guest when no facilitator and no hold`: given users `[a, b]`, both guests, `facilitatorIds` is `[a]`.
  - `normalizeFacilitators does not promote while a facilitator hold is unexpired`: with `room.holds` = `{k: now + 1000}`, `facilitatorIds` stays `[]`.
- [ ] **Step 2:** Run `node --test tests/room-state.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. Import `activeHoldCount` from `guestSeats.js` (Task 2 defines it). Add it in this task as `activeHoldCount(room, now) → number`, counting `room.holds` entries with `expiresAt > now`.
- [ ] **Step 4:** Run `npm test`. Expected: room-state passes. Tests in `ws-handlers.test.js` that relied on delete-on-empty or authed eligibility may fail. Update their expectations here only where the spec changed the behaviour, and list each one you changed in the commit body.
- [ ] **Step 5:** Commit: `feat(rooms): room deadlines, keep empty rooms, hold-aware succession`.

### Task 2: Host key and hold-aware facilitator cap

**Files:**
- Modify: `lib/guestSeats.js`, `lib/wsHandlers.js`, `schemas/ws.js`
- Test: `tests/guest-seats.test.js`, `tests/ws-handlers.test.js`, `tests/ws-schema.test.js`

**Interfaces:**
- Consumes: Task 1 room fields and `activeHoldCount`.
- Produces:
  - `hostKeyMatches(room, presented) → boolean`. Constant-time compare, false for non-strings or a length mismatch.
  - `facilitatorSeatsTaken(room, now) → number`. Equals `room.facilitatorIds.length + activeHoldCount(room, now)`.
  - Login schema: `{ name: 1..80, rejoinKey?: /^[0-9a-f]{32}$/, hostKey?: /^[0-9a-f]{32}$/ }`. `role` and `room` are removed.
  - `admitGuest` sets `room.claimed = true` on any successful admission.
  - When `hostKeyMatches`, `admitGuest` resolves `room.hostGuestKey` through the existing `claimGuestKey`:
    - `live` → `takeOverLive`;
    - `hold` → `restoreHold`;
    - `null` → seat as Facilitator if `facilitatorSeatsTaken < 2`, else as Voter.

    It then issues a guest key and sets `room.hostGuestKey` to it.
  - Without a host key, the guest path is unchanged.
  - `restoreHold` restores the Facilitator seat for the holder. The hold being consumed is the one reserving the seat, so restore when `facilitatorIds.length < 2`. Keep the current check, because the hold was counted while pending.
  - `updateFacilitatorList` refuses a promotion when `facilitatorSeatsTaken(room, now) >= 2`, with the existing message `'A room can have at most two facilitators.'`. Step-down replacement uses the now-universal `isEligibleFacilitator`.
  - `admitMember`, `ws.authed` and the `authed` participant field are deleted. `getRoomParticipants` stops stripping `authed`.

- [ ] **Step 1: Write the failing tests:**
  - `guest-seats`:
    - `hostKeyMatches is true only for the exact key`: wrong key, shorter string, `undefined` and a number all give false.
  - `ws-handlers`:
    - `first host login seats Facilitator and claims the room`.
    - `host key on a live host takes over the seat`: the old socket gets `replaced`, `facilitatorIds` has the new id only.
    - `host key during own hold restores Facilitator`.
    - `host reclaim after hold expiry respects the cap`:
      - one guest auto-promoted plus one guest promoted manually (2 seated) → host seated as Voter;
      - with 1 seated → Facilitator.
    - `promotion refused while a hold reserves the cap`: 1 seated plus 1 unexpired hold, then `changeRole` to Facilitator → error `'A room can have at most two facilitators.'`.
    - `wrong host key joins as a plain Voter`.
  - `ws-schema`:
    - `login rejects role and room are ignored-or-stripped, accepts hostKey hex32, rejects hostKey 'x'`. Use zod's default strip behaviour, and assert `data` has no `role`.
- [ ] **Step 2:** Run `node --test tests/guest-seats.test.js tests/ws-handlers.test.js tests/ws-schema.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. `ws-handlers.test.js` member-path tests (`admitMember`, company rooms) are deleted with `admitMember`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS, except `upgrade-auth`, `ws-server-upgrade` and `return-to-suite`, which Task 6 handles. Note which ones fail.
- [ ] **Step 5:** Commit: `feat(rooms): durable host key and hold-aware facilitator cap`.

### Task 3: Sweep — expiry enforcement and hold-expiry succession

**Files:**
- Create: `lib/roomSweep.js`
- Modify: `lib/wsServer.js`, `lib/wsHandlers.js` (`guestLinkValid`)
- Test: `tests/room-sweep.test.js`, `tests/ws-operations.test.js`

**Interfaces:**
- Consumes: `isRoomExpired`, `expireRooms`, `normalizeFacilitators`, `pruneHolds`.
- Produces:
  - `pruneHolds(room, now) → boolean` in `guestSeats.js`. Deletes expired holds and returns whether any were removed.
  - `closeRoom({ roomName, rooms, participants, sendToRoom, reason })` in `roomSweep.js`. Sends `{ type: 'sessionEnded', payload: { message: reason } }`, deletes participants and the room, then calls `ws.close(1000)` on each socket.
  - `sweepRooms({ rooms, participants, sendToRoom, sendRoomState, now })`:
    - for every expired room, `closeRoom` with reason `'This room has expired.'`;
    - for every other room, if `pruneHolds`, call `normalizeFacilitators` and `sendRoomState`.
  - `createWsServer` runs `sweepRooms` every `config.roomSweepMs`, which is 5 000 by default (add it to `LIMITS`). `stop()` clears that timer.
  - On every message from a seated participant, if `isRoomExpired(rooms.get(roomName), now())`, call `closeRoom` and drop the message.
  - `guestLinkValid` also requires `!isRoomExpired(room, now)`.
  - `handleEndSession` reuses `closeRoom` with reason `'Session ended by facilitator.'`.

- [ ] **Step 1: Write the failing tests:**
  - `room-sweep`:
    - `sweep closes expired rooms and their sockets`: use fake `ws` objects that record `send`/`close`, and assert the `sessionEnded` message and `close(1000)`.
    - `sweep promotes after the hold expires`: before expiry, `facilitatorIds` is `[]`; at `hold + 1`, it is `[longest-present]`, and `sendRoomState` was called once.
  - `ws-operations` (real sockets via `tests/helpers/ws-harness.js`, injected `now`):
    - `expired room is refused at login before the sweep runs`: advance `now` past `ROOM_UNCLAIMED_MS`, log in with the token, and expect the error `'This room has closed or the link is invalid.'`.
    - `message to a room past its 8h deadline closes the sockets`.
- [ ] **Step 2:** Run the two files. Expected: FAIL.
- [ ] **Step 3:** Implement. The harness must create rooms with `addRoom` instead of member logins. Add `createRoomFor(t, server) → { shareToken, hostKey }` to `ws-harness.js`, calling `addRoom` on the server's `rooms`, and expose `rooms` from `startServer`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS, apart from the Task 6 set.
- [ ] **Step 5:** Commit: `feat(rooms): sweep enforces expiry and promotes after hold expiry`.

### Task 4: Turnstile verifier

**Files:**
- Create: `lib/turnstile.js`
- Test: `tests/turnstile.test.js`

**Interfaces:**
- Produces: `createTurnstileVerifier({ secret, expectedHostname, fetchImpl = fetch, timeoutMs = 5000 })`, which returns `verify(token: string, remoteip: string) → Promise<{ ok: true } | { ok: false, reason: 'rejected' | 'unavailable' }>`.
  - It POSTs form-encoded `secret`, `response` and `remoteip` to `https://challenges.cloudflare.com/turnstile/v0/siteverify`, with `signal: AbortSignal.timeout(timeoutMs)`.
  - A network error, abort or non-2xx status gives `unavailable`.
  - `success !== true` or `hostname !== expectedHostname` gives `rejected`.
  - It never logs the token.

- [ ] **Step 1: Write the failing tests**, with a stub `fetchImpl`:
  - `success with matching hostname → ok`. Also assert that the body sent contains `remoteip=1.2.3.4`.
  - `success:false → rejected`.
  - `wrong hostname → rejected`.
  - `fetch rejects → unavailable`.
  - `HTTP 500 → unavailable`.
  - `timeout → unavailable`: the stub never resolves, `timeoutMs` is 20, and the stub honours `signal`.
- [ ] **Step 2:** Run `node --test tests/turnstile.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `node --test tests/turnstile.test.js`. Expected: PASS.
- [ ] **Step 5: Confirm what Cloudflare's test secret returns.** Run `curl -s -w '\n' -d secret=1x0000000000000000000000000000000AA -d response=XXXX.DUMMY.TOKEN.XXXX https://challenges.cloudflare.com/turnstile/v0/siteverify`. Record the returned `hostname` in the commit body; Task 8 sets `TURNSTILE_EXPECTED_HOSTNAME` to it for e2e.
- [ ] **Step 6:** Commit: `feat(rooms): Turnstile siteverify client, fail closed`.

### Task 5: `POST /api/rooms` with caps

**Files:**
- Create: `lib/roomCreation.js`
- Test: `tests/room-creation.test.js`

**Interfaces:**
- Consumes: `verify` from Task 4, and `addRoom` from Task 1.
- Produces: `createRoomHandler({ rooms, verify, now = Date.now, perIpPerHour = 10, maxRooms = 500 })`, which returns an Express handler `(req, res)`.
  - The body is validated by zod: `{ roomName: string 1..200 trimmed, turnstileToken: string 1..2048 }`. Invalid → 400 `{ error: 'invalid_request' }`.
  - Per IP (`req.ip`), keep a list of attempt timestamps in the last hour, recorded **before** `verify` is awaited. If the count is already ≥10 → 429 `{ error: 'rate_limited' }`, and verify is not called.
  - Verify `unavailable` → 503 `{ error: 'verify_unavailable' }`. `rejected` → 403 `{ error: 'verify_failed' }`.
  - After verify resolves, synchronously: if `rooms.size >= maxRooms` → 503 `{ error: 'capacity' }`, else `addRoom`.
  - Success → 201 `{ shareToken, hostKey }`. The response never includes the room key.
  - Prune per-IP entries older than one hour on each call. The map must not grow without bound.

- [ ] **Step 1: Write the failing tests**, calling the handler with fake `req`/`res` (or `supertest`-free `http` against a tiny express app, matching `tests/http-app.test.js` style):
  - `creates a room and returns shareToken and hostKey`: `rooms.size === 1`, and `displayName === 'Sprint 42'`.
  - `missing token → 400 and no verify call`.
  - `11th attempt from one IP within an hour → 429 without calling verify`. A 12th attempt from another IP gets 201.
  - `attempts older than an hour stop counting`: injected `now`.
  - `verify rejected → 403`; `verify unavailable → 503 verify_unavailable`. Both leave `rooms.size === 0`.
  - `concurrent creations at the cap`: `maxRooms` 1, two requests whose `verify` resolves later. Exactly one gets 201 and the other gets 503 `capacity`.
- [ ] **Step 2:** Run `node --test tests/room-creation.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(rooms): POST /api/rooms with Turnstile and caps`.

### Task 6: Remove Suite sign-in; wire HTTP, headers and server

**Files:**
- Modify:
  - `lib/httpApp.js`, `lib/wsServer.js`, `server.js`
  - `package.json`, `package-lock.json`, `.env.example`
  - `.github/workflows/*.yml`, `middleware/securityHeaders.js` (only if the CSP is built there)
- Delete: `lib/upgradeAuth.js`, `tests/upgrade-auth.test.js`, `tests/return-to-suite.test.js`
- Test: `tests/http-app.test.js`, `tests/security-headers.test.js`, `tests/ws-server-upgrade.test.js`

**Interfaces:**
- Consumes: `createRoomHandler` (Task 5) and `createTurnstileVerifier` (Task 4).
- Produces:
  - `createHttpApp({ publicDir, createRoom, turnstileSiteKey, getRoomCount, buildInfo, requestLogger, errorHandler })`. The `auth` parameter is gone. Routes:
    - `GET /` → `index.html` (splash), no auth.
    - `POST /api/rooms` → `createRoom`.
    - `GET /api/config` → `{ turnstileSiteKey }`.
    - `GET /auth/launch` → 302 `/`.
    - `/health` is unchanged.
    - Removed: `/auth/logout`, `/auth/whoami`, `/api/heartbeat`, `/api/me`, `/auth-client`.
  - `POKER_CSP` adds `https://challenges.cloudflare.com` to `script-src` and adds `frame-src https://challenges.cloudflare.com`.
  - `Cross-Origin-Embedder-Policy` is removed from `EXTRA_HEADERS`.
  - `Cross-Origin-Opener-Policy` changes to `same-origin-allow-popups` only if Turnstile fails without it. Verify this in Task 7's browser run, and record the result.
  - `createWsServer({ server, rooms, logger, limits, now })` has no `auth`. `decideUpgrade({ url, rooms })` accepts only a valid `?token=` → `{ ok: true, anonRoom, anonToken }`, else 401.
  - `labelSocket` sets `anonRoom`/`anonToken` only.
  - `server.js`:
    - no auth-client import;
    - builds the verifier from env;
    - fails at startup if `TURNSTILE_SECRET_KEY` or `TURNSTILE_SITE_KEY` is missing;
    - listens on `'127.0.0.1'`;
    - drops the old expiry `setInterval` (Task 3's sweep owns expiry).
  - `package.json`: remove `@suite/auth-client`.
  - CI: drop the "Install the suite auth-client's dependencies" and "Verify the suite link loads" steps, and the auth-client lock path in `cache-dependency-path`. Keep the suite checkout, because the theme drift guard needs it.

- [ ] **Step 1: Write the failing tests:**
  - `http-app`:
    - `GET / serves the splash without a session`: 200, and the body contains `id="create-room-form"`.
    - `GET /auth/launch redirects to /`.
    - `GET /api/me is 404`.
    - `GET /api/config returns the site key`.
  - `security-headers`:
    - `CSP allows Turnstile in script-src and frame-src`.
    - `no COEP header`.
  - `ws-server-upgrade`:
    - `upgrade without token → 401`.
    - `upgrade with a valid token → open`.
    - `cookie alone is ignored`.
- [ ] **Step 2:** Run those three files. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `npm uninstall @suite/auth-client`. In `public/index.html`, add a placeholder `<form id="create-room-form">`; Task 7 fills it.
- [ ] **Step 4:** Run `npm test`. Expected: all PASS. (E2E is red until Task 8.)
- [ ] **Step 5:** Run `grep -rn "auth-client\|authed\|verifySession\|admitMember\|hubUserId" lib server.js public tests --include=*.js --include=*.html`. Expected: no matches.
- [ ] **Step 6:** Commit: `feat!: remove Suite sign-in; public splash, POST /api/rooms, loopback bind`.

### Task 7: Splash page and host key on the join page

**Files:**
- Replace: `public/index.html` (splash)
- Create: `public/js/splash.js`
- Delete: `public/js/app.js`
- Modify: `public/js/guestSession.js`, `public/js/join.js`, `public/css/poker.css` (splash layout only)
- Test: `tests/guest-session.test.js`, `tests/e2e/splash.spec.js`

**Interfaces:**
- Consumes: `POST /api/rooms` and `GET /api/config` (Task 6). Login `hostKey` (Task 2).
- Produces:
  - `guestSession.saveHost(localStorage, { token, hostKey })` stores a single entry under `'scrumPokerHost'`, which holds one room only.
  - `guestSession.loadHostKey(localStorage, token) → string | null`. Returns null when the stored token differs.
  - Splash flow:
    1. Fetch `/api/config`, render Turnstile explicitly (`turnstile.render('#turnstile', { sitekey })`) and keep the token from its callback.
    2. On submit, disable the button and POST.
    3. On 201: `saveHost`, then `guestSession.save(sessionStorage, { token: shareToken, name })`, then `location.assign('/join?token=' + shareToken)`.
    4. On an error: re-enable the button, call `turnstile.reset()`, and show copy keyed by `error`:
       - `rate_limited` → "You've created a lot of rooms recently. Try again later."
       - `capacity` → "Sprintpoker is very busy right now. Try again in a few minutes."
       - `verify_failed`, `verify_unavailable` → "Couldn't verify you're human — try again in a moment."
       - `invalid_request` → "Enter a room name and your name."
  - `join.js` `login` payload adds `hostKey: guestSession.loadHostKey(localStorage, token) || undefined`.
  - Splash markup follows the spec sketch:
    - Header: brand, "part of Sprint Suite", and a "Sign in" link to `https://sprintsuite.uk/`.
    - Hero copy: "Free planning poker. No sign-up."
    - Form: room name (maxlength 200), your name (maxlength 80), `#turnstile`, and a "Create room" button.
    - Promo band: "Want retros, RAID logs and sprint signals too?" plus "Register interest" linking to `https://sprintsuite.uk/request`. Confirm that path against `hub/routes`.
    - A privacy note linking to `/privacy` that names Cloudflare Turnstile. Create `public/privacy.html` with two short paragraphs: what is stored (nothing server-side beyond the in-memory room), and that Turnstile is provided by Cloudflare under its privacy policy.
  - Load the shared theme CSS as `join.html` does, along with the licence-modal script.

- [ ] **Step 1: Write the failing tests:**
  - `guest-session`:
    - `saveHost/loadHostKey round-trip`.
    - `loadHostKey for another token is null`.
    - `storage throwing → null, no exception`.
  - E2E `tests/e2e/splash.spec.js` (uses the Task 8 config env):
    - `create a room and land as Facilitator`: the room heading shows "Sprint 42", and the participant list shows the host with the Facilitator role.
    - `create button is disabled while creating`.
    - `host refresh keeps Facilitator`.
    - `host reopens the room in a fresh tab of the same context and is Facilitator`: sessionStorage is empty, the name prompt appears, and joining gives the Facilitator role.
    - `invite link from Share joins a second browser as Voter`: grant `clipboard-read`, read the copied URL, and assert it matches `/\/join\?token=[0-9a-f]{32}$/`.
    - `hostKey never appears in the URL`: assert on `page.url()` after landing.
- [ ] **Step 2:** Run `node --test tests/guest-session.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. Delete `app.js`, and any CSS that only `index.html`'s old room markup used (check with grep before deleting).
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Then run `npx playwright test tests/e2e/splash.spec.js` after Task 8's config change, or do Task 8's config step first. Record whether COOP needed changing (see Task 6).
- [ ] **Step 5:** Commit: `feat: splash page creates rooms; host key restores Facilitator`.

### Task 8: Move the e2e suite off Suite sessions

**Files:**
- Modify: `playwright.config.js`, and every spec that uses `injectSession`/`seedSession`: `scrum-poker-smoke`, `multi-user-room`, `co-facilitators`, `header-banner`, `licence-modal`, `reconnect`, `guest-co-facilitator`, `anonymous-join`.
- Create: `tests/e2e/helpers/createRoom.js`
- Delete: `tests/e2e/helpers/_auth.js`, `tests/e2e/helpers/seed.js`

**Interfaces:**
- Produces: `createRoom(page, { room = 'Sprint 42', name = 'Host' }) → { shareToken, inviteUrl }`.
  1. Open `/` and fill the form.
  2. Wait until `[name="cf-turnstile-response"]` has a non-empty value.
  3. Click Create, then wait for `#poker-room-section` to be visible on `/join`.
- Config env:
  - `TURNSTILE_SITE_KEY=1x00000000000000000000AA`
  - `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA`
  - `TURNSTILE_EXPECTED_HOSTNAME=<value recorded in Task 4 Step 5>`
  - Remove the HUB, session-DB and app-name env.
  - Remove the "shared sessions DB" reason from the `workers: 1` comment, but keep `workers: 1` (one server).

- [ ] **Step 1:** Update the config and create the helper.
- [ ] **Step 2: Port each spec.**
  - Replace a member host with `createRoom`. Replace member joiners with guests via `inviteUrl`, because every participant is now a guest.
  - Delete tests whose subject no longer exists:
    - `scrum-poker-smoke` "no session bounces away";
    - `reconnect` "a member whose session has gone is sent back through sign-in";
    - `header-banner` "entry screen (index.html #login-section)".
  - Convert the member reconnect tests to the host.
  - List every deleted or converted test in the commit body.
- [ ] **Step 3:** Run `npm run test:e2e`. Expected: all pass. There is a network dependency on Cloudflare's test keys; on a failure, check that first.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `test(e2e): create rooms through the splash page; drop Suite sessions`.

### Task 9: Docs and deploy notes

**Files:**
- Modify: `docs/deployment.md`, `README.md`, `.env.example`

- [ ] **Step 1: Update the docs.**
  - `docs/deployment.md`:
    - Replace every `scrum-poker.uk` with `sprintpoker.uk`.
    - Replace the env section with the new and removed env from Global Constraints.
    - Add the deploy-time checks: the app is reachable only on `127.0.0.1:3005`; Apache's vhost proxies `/` and `/ws` and does not pass a client-supplied `X-Forwarded-For` through unappended (mod_proxy appends by default); the Turnstile widget is created in the Cloudflare dashboard for hostname `sprintpoker.uk`.
    - Remove the auth-client restart coupling note for Poker.
  - `README.md`: replace the Suite sign-in description with the free-room flow.
- [ ] **Step 2:** Run `grep -rn "scrum-poker\.uk\|HUB_API_KEY\|auth-client" docs/deployment.md README.md .env.example`. Expected: no matches.
- [ ] **Step 3:** Commit: `docs: free standalone deploy notes`.

### Task 10: Hub landing tile (suite repo, separate PR)

**Files:**
- Modify: `/var/www/suite/hub/views/landing.eta` (Poker app card around line 84, footer link at line 259)
- Test: the Hub's existing landing tests (`/var/www/suite/hub/tests`; find them with `grep -rln landing tests`)

- [ ] **Step 1:** Add a failing landing test: `Poker card links to https://sprintpoker.uk/ and says Free · No sign-in`.
- [ ] **Step 2:** Make the Poker card an `<a class="appcard" href="https://sprintpoker.uk/">` with the eyebrow "Free · No sign-in", matching how Sprintplan's "No sign-in" is shown. Point the footer "Sprintpoker" link at `https://sprintpoker.uk/`.
- [ ] **Step 3:** Run the Hub's test command (from `hub/package.json`). Expected: PASS.
- [ ] **Step 4:** Commit on a suite branch `feat/poker-free-tile`, and open a PR. It ships with the next Hub deploy; Poker does not depend on it.

---

## Self-review notes

- **Spec coverage.** Every spec item is covered:
  - access model: Tasks 2, 5, 6;
  - abuse controls: Tasks 4, 5, 6 (bind);
  - lifecycle and succession: Tasks 1, 2, 3;
  - sign-in removal: Task 6;
  - headers: Task 6;
  - pages: Task 7;
  - domain and docs: Task 9;
  - Hub: Task 10.
  - The spec's "Hub privacy line" and "remove Hub config key" are Suite follow-ups, deliberately out of scope.
- **Ordering.** E2E is red from Task 6 until Task 8, and unit tests are green at every commit. Tasks 7 and 8 can run in either order, but Task 8's config must exist before Task 7's e2e step.
