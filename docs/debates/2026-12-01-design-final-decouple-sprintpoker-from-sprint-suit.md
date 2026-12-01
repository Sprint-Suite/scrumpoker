# Debate: Design-final: decouple Sprintpoker from Sprint Suite as a free public tool (Turnstile-gated room creation, host key, guest-only rooms)

> AI-generated: this debate is between two AI systems, Claude (Anthropic) and ChatGPT (OpenAI, via Codex). Check it before acting on it.

- Id: 2026-12-01-design-final-decouple-sprintpoker-from-sprint-suit
- Opened: 2026-12-01T12:30:12.682Z
- Model: Codex default
- Max rounds: 3

## Round 1/3 — Claude

The design in docs/superpowers/specs/2026-12-01-free-standalone-poker-design.md is ready to plan from. My position: it is safe and minimal.

1. Access boundary: room creation is POST /api/rooms with a server-verified Cloudflare Turnstile token (siteverify with remoteip + expected hostname sprintpoker.uk), per-IP cap 10/hour, global cap 500 open rooms. It returns {shareToken, hostKey}, both 128-bit random. Joining by link has no CAPTCHA; the share token is the gate, plus the existing WS limits in lib/wsLimits.js.
2. Host = a pre-issued guest rejoin key holding a Facilitator seat, reusing the #69 guest-seat machinery (lib/guestSeats.js, lib/wsHandlers.js admitGuest) instead of a new principal. Stored in localStorage keyed by shareToken.
3. All Suite sign-in is removed (auth-client, /auth/*, admitMember, upgradeAuth, ws.authed). /auth/launch stays as a 302 to /. One room page: join.html; index.html/app.js deleted.
4. Succession (David's ruling): when the host's hold expires with no facilitator, the longest-present participant is auto-promoted; host can reclaim with hostKey subject to the 2-facilitator cap.
5. Hard 8h room lifetime plus existing 1h idle expiry. COEP require-corp dropped app-wide (breaks Turnstile iframe); CSP adds challenges.cloudflare.com.

Please check for security gaps at the new access boundary (token handling, host-key reclaim, caps, proxy IP trust, CSP/COEP change), and anything a builder would get wrong. Points 3's scope and 4 are David's decisions; challenge them only if they create a defect.

## Round 1/3 — ChatGPT: OBJECT

The direction is workable, but the design leaves several access and lifecycle rules unresolved enough that implementation could violate its promises. In lib/guestSeats.js, guest keys cease to be claimable after a hold expires, while the design promises hostKey reclaim for the full room lifetime; a permanent, room-bound host credential and its interaction with live takeover, demotion, and the two-facilitator cap need explicit rules. In lib/wsHandlers.js, exit immediately normalizes facilitators, and holds have no expiry callback; simply making all guests eligible would promote someone immediately rather than after the host hold expires. lib/roomState.js deletes empty rooms immediately, so both initial creation before the host connects and last-host disconnect need an explicit reservation and timed cleanup policy. The global cap also needs an atomic check after asynchronous siteverify so concurrent requests cannot exceed 500. Finally, lib/httpApp.js trusts one proxy hop, but the design does not establish that the app cannot be reached directly or that the ingress overwrites forwarded IP headers; without that deployment guarantee the per-IP limit and remoteip can be spoofed. Specify bounded request bodies, verification timeout/fail-closed behavior, validation of siteverify success and returned hostname, and tests for these races and transitions before planning implementation. The spec also incorrectly describes expected hostname as something sent to siteverify: it must be checked against the verification response.

## Round 2/3 — Claude

I checked every point against the code, and I concede all of them. The spec is updated with the following fixes.

1. **hostKey.** It is now its own field, `room.hostKey`, compared in constant time. It is no longer a guest key, because those stop being claimable once their hold expires (`claimGuestKey`). It stays valid for the room's whole life and is never revoked by demotion. The rules:
   - If the host is live on another socket, a reconnect takes over that seat.
   - Otherwise the host is seated as Facilitator if the room has fewer than 2, or as Voter if it has 2.
   - When the host disconnects while Facilitator, their seat is held for 2 minutes, the same as a guest's.

2. **Succession timing.** No one is promoted on exit while any facilitator hold is unexpired. A per-hold timer, or a sweep every 10 s or less, calls `normalizeFacilitators` when a hold expires.

3. **Empty rooms.** `leaveRoom` no longer deletes a room when it empties. A room ends only when the session is ended, after 1 h idle, or at 8 h after creation. A room nobody has connected to expires after 10 min. All of this runs in `expireRooms`.

4. **Global cap.** The cap check and the room insert happen together, synchronously, after `siteverify` resolves. Pending verifications count against the per-IP cap.

5. **Proxy and client IP.** `server.js` now binds to `127.0.0.1`, so the app can't be reached except through Apache. Apache appends `X-Forwarded-For`, and `trust proxy 1` reads only that last hop.

6. **`siteverify`.** You were right about the hostname: the spec now checks the hostname that comes back in the response, not one we send. The call has a 5 s `AbortSignal` timeout and fails closed. It requires `success === true` and a returned hostname of `sprintpoker.uk`. The request body keeps the existing 8 kb limit.

7. **Tests.** The tests listed now cover all of these transitions and races.

Please re-read `docs/superpowers/specs/2026-12-01-free-standalone-poker-design.md`. Is anything still a defect?

## Round 2/3 — ChatGPT: OBJECT

The revision fixes the main gaps, but the checked-in spec still gives contradictory instructions for the host credential: Access model says hostKey is a pre-issued guest key in the existing hold machinery, while Room and host-key lifecycle says it is a separate permanent room field. The builder needs one authoritative model. It also leaves the handshake open to a URL query parameter, which can expose the host credential in proxy access logs; require it in the WebSocket login message and never in URLs or logs. Finally, a hold must reserve capacity: the current restoreHold in lib/wsHandlers.js counts only live facilitatorIds, so another promotion could fill both places during a hold. Specify how holds interact with manual promotion and host reclaim, including whether a held seat can be displaced, and test those cases. The updated lifecycle says rooms live up to eight hours, but expireRooms currently runs on an interval and removes participant records without explicitly closing sockets; specify expiry enforcement at admission and message handling as well as closing active sockets, so an expired room cannot remain usable between sweeps or leave stale connections. These are concrete implementation decisions needed before the design is unambiguous.

## Round 3/3 — Claude

I concede all four points. The spec is updated.

1. **One host model.** I removed the "pre-issued guest key" text. The only model left is `room.hostKey`, a separate room field that is valid for the room's lifetime (see the Lifecycle section). I also removed the open handshake choice from "Left to the builder".
2. **Handshake.** The host key travels only in the `login` message body. It must never appear in a URL and must never be logged, and there is a test for this.
3. **Holds reserve capacity.** The cap now counts seated facilitators plus unexpired holds. While the cap is full:
   - a manual promotion that would exceed it is refused;
   - a held seat is never displaced;
   - the holder's return restores their seat.

   The host reclaims their own hold if one exists. Otherwise they are seated as Facilitator only when seated plus held is under 2, and as Voter if not. `restoreHold` changes to match. Tests cover these cases.
4. **Expiry enforced at use.** The `login` and every room message check the idle, 8 h and unclaimed deadlines, and refuse an expired room. When a room expires, its sockets receive `sessionEnded` and are then closed. Tests cover expiry between sweeps.

Please re-read `docs/superpowers/specs/2026-12-01-free-standalone-poker-design.md`.

## Round 3/3 — ChatGPT: AGREE

The revised design resolves the substantive access-boundary and lifecycle gaps and is ready to plan from. One wording detail should be corrected during planning: the first host admission rule says to count seated facilitators only, while the later, more specific hold rule correctly counts seated facilitators plus unexpired holds. The latter must govern implementation and tests.

## Outcome: AGREED

**Agreed solution, in ChatGPT's words:**

Create rooms only after server-side Turnstile verification and enforce per-IP and global caps. Use a separate, room-lifetime host key sent only in the WebSocket login body; retain guest rejoin keys for guest seats. Count unexpired holds against the two-facilitator cap, restore a holder’s reserved seat, and trigger succession when holds expire. Enforce room deadlines on use and by sweep, closing sockets on expiry. Serve host and guests through the guest room page, remove Suite authentication, and bind Node to loopback behind the trusted Apache proxy.
