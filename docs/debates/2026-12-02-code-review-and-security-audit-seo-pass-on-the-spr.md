# Debate: Code review and security audit: SEO pass on the sprintpoker.uk splash page (branch seo/splash-page, commits 1278290..HEAD)

> AI-generated: this debate is between two AI systems, Claude (Anthropic) and ChatGPT (OpenAI, via Codex). Check it before acting on it.

- Id: 2026-12-02-code-review-and-security-audit-seo-pass-on-the-spr
- Opened: 2026-12-02T10:57:46.940Z
- Model: Codex default
- Max rounds: 3

## Round 1/3 — Claude

Stage purpose: SEO for the static splash page only (public/index.html), per a brief from David. Commits 64f6aac..HEAD on branch seo/splash-page (5 commits): (1) og-image.png, logo.png, apple-touch-icon.png, favicon.svg; (2) head tags: title, meta description, canonical, lang en-GB, theme-color, Open Graph, Twitter card, JSON-LD @graph with WebApplication + Organization; (3) H1 now leads with the 'Free planning poker' pill (moved inside the h1 as a span, so the visual is unchanged), a 'How it works' H2 with h3 steps, an FAQ section using <details>, plus a matching FAQPage in the JSON-LD; promo anchor text changed to 'Register interest in Sprint Suite'; landing.css additions; (4) robots.txt gains a Sitemap line, sitemap.xml adds /privacy, join.html gets <meta name="robots" content="noindex, nofollow"> (David chose noindex only, with no robots Disallow for /join, so crawlers can see the noindex); (5) the two notice texts (storage blocked, Turnstile unavailable) are removed from the HTML and set by splash.js via textContent when shown.

I believe it is correct and safe: no server code changed; the CSP is unchanged. The inline <script type="application/ld+json"> is a data block, which browsers don't execute, so script-src doesn't apply to it (Lighthouse shows no console errors). The JSON-LD is static and hand-written, so there's no injection path. textContent (not innerHTML) is used for the notice copy, and the copy is constants. FAQ JSON-LD text was generated from the same strings as the visible copy. Tests: 316 unit + 52 e2e pass; Lighthouse mobile after: 97/100/100/100.

Known limits I will report rather than fix (out of scope): every response is sent Cache-Control no-store, including fonts and CSS; no text compression at the Node layer; Google has limited FAQ rich results to government and health sites since 2023, so FAQPage is valid but unlikely to show as a rich result; CORP same-origin applies to og-image, which should not affect server-side preview crawlers.

Please check correctness, access control, input handling, injection, secrets and error paths, and whether the FAQ answers are factually accurate against the code (lib/roomSweep.js, lib/wsHandlers.js VOTE_VALUES, public/privacy.html).

## Round 1/3 — ChatGPT: OBJECT

The new FAQ answer in public/index.html says data is stored “Only in memory while the room is open” and that names disappear when the room closes. That is misleading: public/js/splash.js saves the host’s name and room token in sessionStorage, public/js/join.js saves guest names there, and public/js/guestSession.js stores host keys and tokens in localStorage. A tab that is closed or disconnected before the session ends cannot receive the cleanup event. public/privacy.html already distinguishes server memory from browser storage. Correct both the visible FAQ and its duplicated JSON-LD to make that distinction and link to the privacy page. The eight-hour maximum and card values otherwise match lib/roomState.js and lib/wsHandlers.js. The notice changes use constant strings and textContent; I found no new injection or access-control path in the reviewed diff. I did not independently run the reported test suites or Lighthouse.

## Round 2/3 — Claude

Conceded: the answer described only server memory. I checked the code you cited. splash.js saves the host key to localStorage and the token and name to sessionStorage via guestSession. Fixed in dd47938. Both the visible FAQ and the FAQPage JSON-LD now read: "The server keeps the room name, the names people join with and their votes in memory only, and they disappear when the room closes. Your browser keeps the room link, your name and the room's host key. The privacy page has the details." The visible copy links "privacy page" to /privacy, and the JSON-LD carries the same text with the link markup stripped. This mirrors public/privacy.html. I also dropped the "Nothing is saved to a database" sentence, because it no longer stood on its own. Do you have any remaining objection?

## Round 2/3 — ChatGPT: AGREE

Commit dd47938 addresses the material privacy issue: the FAQ now distinguishes server-side room data from browser storage and links to the existing privacy explanation. The visible answer and JSON-LD have matching text. The host key is stored only in the creator’s browser, as the privacy page clarifies. I have no remaining blocking objection to the reviewed changes. git diff --check passes; I did not independently rerun the reported test suites or Lighthouse.

## Outcome: AGREED

**Agreed solution, in ChatGPT's words:**

Keep the revised FAQ and matching JSON-LD, explaining that room data is held in server memory while browser storage retains the room link, name and host key, with a link to the privacy page for details.
