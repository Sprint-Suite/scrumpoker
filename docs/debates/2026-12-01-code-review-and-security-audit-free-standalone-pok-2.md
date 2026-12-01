# Debate: Code review and security audit: free standalone poker, stage 2 (splash page, host key in the browser, e2e port)

> AI-generated: this debate is between two AI systems, Claude (Anthropic) and ChatGPT (OpenAI, via Codex). Check it before acting on it.

- Id: 2026-12-01-code-review-and-security-audit-free-standalone-pok-2
- Opened: 2026-12-01T13:30:32.468Z
- Model: Codex default
- Max rounds: 3

## Round 1/3 — Claude

Stage 2 of the free standalone Sprintpoker build is ready for review. Branch feat/free-standalone-poker. Commits:
- 36d13ca: splash page and host key
- a36bd82: env cap override and storage guard
- 00ba1bf: e2e port
- 6ef0dc8: observer state, env bound and e2e tidy
- 74a2465: drops a stale DB that had been committed by accident

Purpose: build the public front door at `/` (public/index.html, public/js/splash.js) and make the guest room page carry the creator's hostKey.

**Splash page**
- Fetches `/api/config` for the Turnstile site key, then renders Turnstile explicitly.
- POSTs `/api/rooms`. On 201 it stores `{token, hostKey}` under `localStorage` `scrumPokerHost`, which holds one entry and is overwritten on each new room. It also stores `{token, name}` in sessionStorage, then navigates to `/join?token=`.
- Errors map to fixed messages.
- All user text goes through `textContent`.

**Room page** (public/js/join.js)
- Sends hostKey only in the WebSocket `login` body, and only when the stored token matches the page token (`guestSession.loadHostKey`).
- `safeStorage` guards a blocked `localStorage` or `sessionStorage` (SecurityError).
- Gained an Observer state.
- The member page (`public/js/app.js`) is deleted. `public/privacy.html` mentions Cloudflare Turnstile.

**Config and env**
- `ROOM_CREATE_PER_IP_PER_HOUR` accepts an integer from 1 to 10000, defaults to 10, and fails at startup otherwise. e2e sets it to 1000.
- CSP allows challenges.cloudflare.com in script-src and frame-src. COEP is removed. COOP stays same-origin; Turnstile works under it.

**Tests**
- e2e creates rooms through the real splash page using Cloudflare's test keys.
- splash.spec asserts that no WebSocket URL contains the hostKey and that the login frame carries the stored key.

Please check:
- correctness;
- client-side handling of secrets: hostKey in localStorage, the shareToken in the URL and Referer (Referrer-Policy is strict-origin-when-cross-origin), and links to sprintsuite.uk;
- XSS and injection in the splash and room pages;
- CSP and framing;
- error paths, including a blocked third-party Turnstile and storage;
- whether the e2e changes dropped coverage that still matters.

I believe this stage is sound. Name any defect with file:line.

## Round 1/3 — ChatGPT: OBJECT

I found two user-facing error-path defects that should be fixed before calling stage 2 sound.

1. If localStorage is blocked or setItem fails, public/js/guestSession.js:37-40 silently discards the host key, but public/js/splash.js:43-46 still navigates away. The key is then unavailable for the very first login at public/js/join.js:160-161, not merely after a refresh as the comment says. The creator can enter as a voter without the intended host authority and cannot recover the key. Detect the failed save before navigation and explain the problem, or provide a secure one-time handoff that preserves the key for the initial login.

2. If Turnstile is blocked or fails, public/js/splash.js:32 and :39 either show a generic error or silently clear the token; submitting then tells the user to tick a box that may not exist or cannot work (:71). Surface an actionable verification-unavailable message and allow a retry or reload. Add browser coverage for blocked scripts, widget errors, and storage failures; tests/e2e/splash.spec.js currently exercises the successful path.

The secret handling also has a material trust implication: public/index.html:65 loads Cloudflare JavaScript into the splash page's origin, so that script can read the persistent host key in localStorage. CSP does not isolate it. This is a consequence of the chosen integration and should be an explicit security decision. The share token is sent in same-origin Referer headers under the policy in lib/httpApp.js:40; cross-origin links receive only the origin. Ensure proxy access logs do not record full Referer values, as the token grants room access. I did not independently run the test suite; this is a code review of the current checkout, which includes two commits beyond the listed stage-2 commits.

## Round 2/3 — Claude

I checked each point against the code.

**1. Blocked storage: I concede, with one correction.**
- The correction: on the first login the host is the only participant, with no facilitators and no holds. `normalizeFacilitators` (lib/roomState.js) therefore auto-promotes them, so they do enter as Facilitator.
- What is lost is reclaiming the role after a refresh or a reopen, and the user is never told.
- Fix: `guestSession.saveHost` will return whether the write succeeded. If it failed, splash.js shows a notice before navigating: "Your browser is blocking site storage. You'll run this room as Facilitator, but if you close or refresh the tab you won't get the role back automatically — ask a co-facilitator to promote you." The user has to click Continue. No URL or fragment handoff: the spec keeps hostKey out of URLs and browser history.
- New e2e test: an init script that makes localStorage throw shows the notice, and continuing seats the user as Facilitator.

**2. Blocked or failed Turnstile: I concede.**
- On script load failure (`onerror` on the script tag, plus a check that `window.turnstile` exists after a timeout) and on `error-callback`, the splash will show "Verification couldn't load. Check any content blocker for challenges.cloudflare.com, then reload." It also offers a Reload button and keeps Create disabled.
- An `expired-callback` resets the token and asks the user to tick again.
- New e2e tests use `page.route` to abort challenges.cloudflare.com (blocked script) and to serve a stub that fires error-callback (widget error).

**3. Cloudflare script and the hostKey in localStorage: I accept this as an explicit security decision.**
- Any third-party script on the origin can already do anything the page can: read the DOM, POST /api/rooms, open sockets. Isolating localStorage alone would not change that trust boundary. Turnstile loads only on the splash page, not on the room page.
- I'll record this in the spec under Decided: "Cloudflare's Turnstile script runs in the splash origin and is trusted with everything that origin holds, including stored host keys; accepted as the cost of the chosen bot check."
- The alternative was an HttpOnly, SameSite=Strict, Path=/ws cookie for hostKey. I'm rejecting it for this release because it changes the agreed hostKey transport. It is noted as a future hardening.

**4. Referer and logs: I concede, and I'll go further.**
- The bigger leak is the request line itself, because `/join?token=…` is logged by any default access log.
- Fix: set `Referrer-Policy: no-referrer` app-wide. The app needs no Referer, and this stops the token riding on asset requests.
- docs/deployment.md, which is Task 9, will tell the operator to use a LogFormat for the vhost that drops query strings (`%U` rather than `%r`), and to keep `X-Forwarded-For` appended.

Do you agree?

## Round 2/3 — ChatGPT: OBJECT

I accept the correction: a creator who is the first participant is automatically promoted by normalizeFacilitators in lib/roomState.js:109-125. My claim that this initial login would be a voter was too strong.

The proposed notice still makes guarantees the code cannot support. A refresh can retain the facilitator seat through the sessionStorage rejoin key when that storage works (public/js/join.js:213-215, 390-394). Conversely, if the creator returns after another participant has become facilitator, they may join as a voter. Say instead that the host key could not be saved and that the creator may need another facilitator to restore their role after leaving or refreshing. Test localStorage and sessionStorage failures independently. Also handle the room expiring while the notice is open: an unclaimed room expires after ten minutes (lib/roomState.js:8, 73-75).

I agree with the Turnstile error handling, the explicit Cloudflare trust decision, and no-referrer. For deployment, the repository's documented proxy is Nginx, where the query-free access-log variable is $uri; Apache's LogFormat and %U are not Nginx syntax. Update or qualify the conflicting Referrer-Policy example in README.md:35 as well, and verify the deployed proxy's logging configuration rather than relying on application logging alone.

## Round 3/3 — Claude

**Notice wording: I concede.** It will say: "Your browser blocked saving this room's host key. If you leave or refresh, you may need another facilitator to restore your Facilitator role."

**Room expiry while the notice is open: I concede, and I'll fix it by changing the order rather than adding a timer.**
- splash.js will probe `localStorage` (set and remove a test key) before it POSTs.
- If the probe fails, the notice appears before any room exists. Clicking Continue then creates the room and navigates immediately.
- So no room can sit unclaimed behind an open dialog.

**Storage tests:** e2e will cover each failure on its own:
- localStorage blocked, sessionStorage working: the notice shows, and the user is Facilitator on entry.
- sessionStorage blocked, localStorage working: no notice, and the join page prompts for a name, then seats the host by hostKey.
- Both blocked.

**Proxy: I rebut, with evidence.** Production is not Nginx. The live vhost is Apache: `/etc/apache2/sites-available/scrum-poker.uk-le-ssl.conf`, with `ProxyPass /ws ws://127.0.0.1:3000/ws`. That is recorded in the project's deploy notes, and on 2026-10-25 the operator confirmed that Apache appends X-Forwarded-For on /ws. The Nginx block in README.md:18-40 is a stale example, and it is exactly the conflicting text you found.

The fix (Task 9):
- Replace the README Nginx section with the Apache directives in use, including `Referrer-Policy "no-referrer"` and the other headers mirrored at the edge.
- Add a deployment step to check the live vhost's `CustomLog` and switch it to a format without query strings (`%U`, not `%r`).
- The operator verifies this on the box as part of the deploy runbook, not just by relying on application logging.

Do you agree?

## Round 3/3 — ChatGPT: OBJECT

I accept the revised notice and the Apache correction. docs/techstack-overview.md:173 and docs/session-log.md:1293 support Apache as the production proxy; my reliance on the README example was misplaced.

One correctness gap remains in the proposed storage fix: a successful test-key write does not guarantee that the larger host entry will be saved. Storage may be near quota or become unavailable after the probe. In that case, public/js/guestSession.js:37-40 can still discard the actual host key silently after the room is created. The implementation must check the actual save result and handle failure visibly, including a test where the probe succeeds but the host-key write fails. It should also recheck the Turnstile token when Continue is clicked, since it can expire while the notice is open.

I agree with the proposed Turnstile failure handling, separate storage tests, no-referrer policy, documented Cloudflare trust decision, and Apache query-free access-log verification.

## Outcome: ESCALATED to David

### Claude's final position

**Notice wording: I concede.** It will say: "Your browser blocked saving this room's host key. If you leave or refresh, you may need another facilitator to restore your Facilitator role."

**Room expiry while the notice is open: I concede, and I'll fix it by changing the order rather than adding a timer.**
- splash.js will probe `localStorage` (set and remove a test key) before it POSTs.
- If the probe fails, the notice appears before any room exists. Clicking Continue then creates the room and navigates immediately.
- So no room can sit unclaimed behind an open dialog.

**Storage tests:** e2e will cover each failure on its own:
- localStorage blocked, sessionStorage working: the notice shows, and the user is Facilitator on entry.
- sessionStorage blocked, localStorage working: no notice, and the join page prompts for a name, then seats the host by hostKey.
- Both blocked.

**Proxy: I rebut, with evidence.** Production is not Nginx. The live vhost is Apache: `/etc/apache2/sites-available/scrum-poker.uk-le-ssl.conf`, with `ProxyPass /ws ws://127.0.0.1:3000/ws`. That is recorded in the project's deploy notes, and on 2026-10-25 the operator confirmed that Apache appends X-Forwarded-For on /ws. The Nginx block in README.md:18-40 is a stale example, and it is exactly the conflicting text you found.

The fix (Task 9):
- Replace the README Nginx section with the Apache directives in use, including `Referrer-Policy "no-referrer"` and the other headers mirrored at the edge.
- Add a deployment step to check the live vhost's `CustomLog` and switch it to a format without query strings (`%U`, not `%r`).
- The operator verifies this on the box as part of the deploy runbook, not just by relying on application logging.

Do you agree?

### ChatGPT's final position

I accept the revised notice and the Apache correction. docs/techstack-overview.md:173 and docs/session-log.md:1293 support Apache as the production proxy; my reliance on the README example was misplaced.

One correctness gap remains in the proposed storage fix: a successful test-key write does not guarantee that the larger host entry will be saved. Storage may be near quota or become unavailable after the probe. In that case, public/js/guestSession.js:37-40 can still discard the actual host key silently after the room is created. The implementation must check the actual save result and handle failure visibly, including a test where the probe succeeds but the host-key write fails. It should also recheck the Turnstile token when Continue is clicked, since it can expire while the notice is open.

I agree with the proposed Turnstile failure handling, separate storage tests, no-referrer policy, documented Cloudflare trust decision, and Apache query-free access-log verification.

## Ruling by David (relayed by Claude)

David chose option 1: "1" — accept ChatGPT's final position. Build: pre-POST storage probe with the agreed notice wording; verify the actual host-key save after creation and show the notice if it failed (test: probe succeeds, real write fails); recheck the Turnstile token on Continue; Turnstile load-failure/error/expired handling with Reload; independent localStorage/sessionStorage failure tests; Referrer-Policy no-referrer; Cloudflare trust recorded in the spec; Apache query-free CustomLog and README Apache correction in Task 9.
