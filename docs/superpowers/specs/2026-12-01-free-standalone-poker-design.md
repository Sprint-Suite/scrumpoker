# Free standalone Sprintpoker — design

**Status:** draft, awaiting David's approval · 2026-12-01

**Done means:** anyone can open sprintpoker.uk, tick a box, create a room as
Facilitator, share a link in Teams, and run poker with no Suite account. The Hub
landing page's Poker tile links there. Anything else is a new project.

## Why

Poker becomes a free tool. It is useful by itself, and it advertises Sprint Suite.
That means it can no longer sit behind the Suite login. Because it is open to the
public, it has to resist bots and abuse without accounts.

This also replaces the Delegated Host grant design
(`docs/debates/2026-11-08-…`, branch `docs/delegated-host-debate`). Anyone can now
host, so a non-Suite facilitator needs nothing extra. That branch can be closed
unmerged.

## Goals

- The splash page at `/` does two jobs: it promotes the Suite, and it has a "Start a
  room" form (room name, your name, Turnstile tick box, Create).
- Whoever creates a room is its Facilitator automatically and goes straight in.
- The existing Share button copies the invite link. People who open the link join as
  guests, exactly as they do today, including promotion to Facilitator (#69).
- Rooms expire: after **1 hour idle** (as today) and after **8 hours** at most,
  whether or not they are in use.
- Bots are held back by a tick-box check on room creation, plus server-side caps.

## Non-goals

- Accounts, saved history, paid tiers. "Suite extras later" is a future project.
- Rooms that survive a restart. They still live in memory
  ([[restart-wipes-active-rooms]]).
- A redesign of the Hub landing page.

## Anti-goals (a failure even if it works)

- Picture CAPTCHAs, or making people who join from a link pass any check.
- Room links that can be guessed, or a way to become Facilitator of someone else's
  room except through promotion inside that room.
- Leaving the Suite sign-in code half removed. One access path only.

## Approaches considered

- **Change Poker in place (chosen).** Remove the Suite sign-in and make the splash
  page the front door. The room, voting and guest code all stay.
- *Fork a separate free app.* Rejected: two copies of the same code to maintain.
- *Both paths (signed-in company rooms plus free rooms).* Rejected by David (option
  1): it doubles what has to be secured and tested.
- *Room creation on the Hub landing page.* Rejected by David: it couples the Hub to
  Poker. The Hub change is limited to the tile link.
- **Bot check: Cloudflare Turnstile (chosen by David)** over self-hosted ALTCHA.
  Turnstile catches more bots and never shows a picture puzzle. The cost: visitor
  data goes to Cloudflare, and if Cloudflare is down, nobody can create a room.

## Decided

**Access model**
- `POST /api/rooms` takes `{ roomName, turnstileToken }`. The server checks the
  token with Cloudflare `siteverify`, sending the client IP and an expected
  hostname, and creates the room. It responds with `{ shareToken, hostKey }`.
  The `turnstileToken` is never trusted without that server-side check.
- The internal room key and both tokens are random (≥128 bits, `crypto.randomBytes`). The room
  name the user typed is a display label only, never a key. The room key is no longer
  `${companyId}-${room}` ([[room-key-company-id-format]] stops applying).
- The browser then connects over WS using the existing `?token=<shareToken>` path. It
  presents `hostKey` the same way a returning guest presents its rejoin key, and the
  server seats it as Facilitator. **My call:** implement `hostKey` as a pre-issued
  guest key that holds a Facilitator seat, so the host reuses the #69 rejoin path
  (refresh and reconnect keep the Facilitator role) instead of a third kind of
  participant. Read [[guest-rejoin-key-invariants]] before touching it.
- Everyone is now a guest: `ws.authed` and `admitMember` go away.

**Facilitator succession** (David, option 1)
- When the host's held seat expires and the room has no Facilitator, the
  longest-present participant is promoted automatically. This replaces the
  `authed`-only rule in `isEligibleFacilitator`: every participant is now eligible.
- The host can always reclaim Facilitator for the room's life by presenting
  `hostKey`, subject to the 2-facilitator cap. If the cap is full, they rejoin as a
  Voter and can be promoted.

**Bot and abuse controls** (all server-side, at room creation)
- Turnstile on `POST /api/rooms` only. Joining by link has no check: the 128-bit
  share token is already the gate, and the existing WS connection and message limits
  (`lib/wsLimits.js`) still apply.
- Per-IP room-creation cap. My call: 10 per hour, using `req.ip` behind the existing
  `trust proxy 1`.
- Global cap on open rooms. My call: 500. Past it, `POST /api/rooms` returns 503 with
  a friendly message.
- Hard room lifetime of 8 hours, enforced in `expireRooms` alongside the existing
  idle expiry.
- Name and room-label length limits as today (80 chars). Text is rendered as text,
  never as HTML.

**Removal of Suite sign-in**
- Remove the `@suite/auth-client` dependency, the `/auth/*` and `/api/heartbeat`
  routes, `/api/me`, `lib/upgradeAuth.js`, `requireEntitled`, the member branch of
  `decideUpgrade`, and `admitMember`. Delete their tests too.
- `GET /auth/launch` stays as a 302 to `/`. The Hub dashboard's Poker tile and old
  bookmarks then land on the splash page instead of erroring.
- Hub API key `HUB_API_KEY_POKER` and Poker's Hub env vars are no longer read. Remove
  them from prod env at deploy. Removing them from the Hub's config is a Suite-side
  follow-up.

**Headers**
- CSP adds `https://challenges.cloudflare.com` to `script-src` and `frame-src` (and
  `connect-src` if Turnstile requires it) on the splash page.
- `Cross-Origin-Embedder-Policy: require-corp` blocks the Turnstile iframe. Drop COEP
  on the splash page. My call: drop it app-wide, since nothing uses
  SharedArrayBuffer, and one policy beats two.

**Pages** (my call: one room page, the guest page)
- `/` serves the splash page (sketch below), no auth.
- The guest page (`join.html` + `join.js`, reached by `?token=<shareToken>`) becomes
  the only room page, for host and guests alike. Since #69 it already has the
  facilitator controls. The member UI (`index.html` + `app.js`, ~770 lines) is
  deleted. The invite link format does not change.
- After creating, the splash page stores `hostKey` in `localStorage` keyed by
  `shareToken`, then navigates to the room page. The room page presents it on
  connect, so a refresh or a reopened tab restores the host for the room's life.
  There is no separate `roomId` in any URL: `shareToken` is the only room handle a
  browser sees.
- The splash page links to a privacy note that mentions Cloudflare Turnstile. My
  call: a short Poker `/privacy` section, plus a line in the Hub privacy page as a
  Suite follow-up.

```
┌───────────────────────────────────────────────────────────┐
│ ◆ Sprintpoker              part of Sprint Suite  [Sign in]│
├──────────────────────────────┬────────────────────────────┤
│ Free planning poker.         │  Start a room              │
│ No sign-up.                  │  Room name  [Sprint 42   ] │
│ • Share one link in Teams    │  Your name  [           ]  │
│ • Rooms vanish after 8 hrs   │  ☑ Turnstile               │
│                              │  [ Create room → ]         │
├──────────────────────────────┴────────────────────────────┤
│ Want retros, RAID logs and sprint signals too?            │
│ Sprint Suite: six tools, one login. [Register interest]   │
└───────────────────────────────────────────────────────────┘
```

"Sign in" and "Register interest" link to the Hub (`sprintsuite.uk`). Style comes
from the shared theme ([[theme-suite-architecture]]).

**Hub (suite repo, small)**
- The landing page's Poker tile and footer link point to `https://sprintpoker.uk/`,
  labelled as free, with no sign-in. This ships with the next Hub deploy. Poker does
  not depend on it.

**Domain** (David)
- Poker is live at `https://sprintpoker.uk`. The Turnstile widget is registered for
  that hostname, and `siteverify` checks it. The `scrum-poker.uk` references in
  `docs/deployment.md` are stale: correct them in this work.

## Left to the builder

- Splash copy and layout details within the sketch.
- The exact WS handshake for `hostKey` (query param versus first `login` message),
  provided it reuses the guest-key machinery.
- Turnstile site and secret keys come from env (`TURNSTILE_SITE_KEY`,
  `TURNSTILE_SECRET_KEY`). Tests use Cloudflare's documented always-pass and
  always-fail test keys. David creates the real keys in the Cloudflare dashboard.
- Migration: none. Rooms are in memory, and a deploy already wipes them.

## Risks to watch

- **Where the weight belongs:** `POST /api/rooms` and the host-key path are now the
  whole access boundary. They get the real tests: forged or missing Turnstile tokens,
  per-IP and global caps, and a guest trying to claim a seat with a guessed or reused
  `hostKey`.
- A host who closes the tab is the last member. Today a guest who leaves last closes
  the room. Make sure the host's held seat keeps the room alive for the hold window,
  so a refresh doesn't destroy it.
