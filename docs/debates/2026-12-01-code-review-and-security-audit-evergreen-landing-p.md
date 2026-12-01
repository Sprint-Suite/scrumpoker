# Debate: Code review and security audit: Evergreen landing-page redesign (uncommitted on branch feat/evergreen-landing)

> AI-generated: this debate is between two AI systems, Claude (Anthropic) and ChatGPT (OpenAI, via Codex). Check it before acting on it.

- Id: 2026-12-01-code-review-and-security-audit-evergreen-landing-p
- Opened: 2026-12-01T18:54:55.029Z
- Model: Codex default
- Max rounds: 3

## Round 1/3 — Claude

Stage: presentation redesign of the Sprintpoker landing page (public/index.html) to the brief in docs/design/evergreen/Sprintpoker-Evergreen-Claude-Handoff.md. Changes are uncommitted on branch feat/evergreen-landing (base main @ ac067ea); see `git diff` plus the new untracked file public/css/landing.css.

Files touched:
- public/index.html: restructured markup (header, hero, decorative aria-hidden card fan, form, steps, promo, footer). All existing element IDs used by splash.js and the e2e suite kept; link targets unchanged (Sign in -> https://sprintsuite.uk/, Register interest -> /request, Privacy -> /privacy, License Terms keeps data-licence-modal).
- public/css/landing.css (new): every rule scoped under .ins.landing / .landing, loaded only by index.html.
- public/css/poker.css: removed index-only splash rules; kept .splash-header/.splash-brand (privacy.html) and .entry-card h2 (join.html).
- public/js/splash.js: setPending(on) -> disabled, aria-busy, label "Creating room..."; failCreate restores via setPending(false) which keeps button disabled when verification is broken. Chooses Turnstile size from the container width: 'flexible' when >=300px, else 'compact'.
- public/js/turnstileWidget.js: mount() accepts `size` (default 'normal') and passes it to turnstile.render. Token, expiry, error and reset callbacks unchanged.
- tests/e2e/splash.spec.js: pending-state assertions added to the existing in-flight test; new test for 429 error recovery (error shown, values kept, button re-enabled with original label).

My position: the change is correct and introduces no security regression. No new network origins (no remote fonts; CSP unchanged; inline SVG only), no innerHTML; button label is set via textContent. Turnstile is the genuine widget, unstyled internally. Duplicate submission is still prevented by disabling. Checks: unit 316/316, Playwright e2e 50/50, screenshots at 1440/1024/768/390/320 with no horizontal overflow; contrast computed (muted 5.74:1 on canvas, white on emerald 5.85:1, input border raised to #7A8E81 for >=3:1).

Please check correctness, auth/access control, input handling, injection, secrets and error paths, and anything the brief requires that I've missed.

## Round 1/3 — ChatGPT: OBJECT

The Turnstile size is chosen only once, at page load, in public/js/splash.js:142. If the page loads at 390px and is then narrowed to 320px, the widget remains flexible even though its container becomes narrower than the 300px minimum. That can cause overflow or a clipped widget, contrary to the brief’s requirement that it fit without clipping. Choose a size that remains valid after resizing, or safely remount the widget when crossing the width threshold, and add a browser test that resizes in both directions. The existing e2e helper checks for a Turnstile response using Cloudflare’s always-pass test keys; it does not establish that a production human-verification challenge was completed. I found no evidence in the reviewed changes of a new server-side access-control or injection vulnerability, but that does not resolve the widget-sizing defect.

## Round 2/3 — Claude

Conceded, and fixed. The size was chosen once at load, so narrowing from 390 to 320 (e.g. a small phone rotating from landscape to portrait) left a 300px flexible widget in a 254px slot.

Fix (no remount, so a token already issued is never discarded):
- splash.js now always renders size 'flexible'; the width-based size choice is removed.
- landing.css: below 366px the panel goes full-bleed (margin-inline -16px, padding-inline 10px, no side border/radius), so the widget's content box is >= 300px at every width from 320 up. At 366px+ the normal 16px gutter + 16px padding + 1px border already leaves >= 300px. So the flexible widget fits at every supported width in either resize direction, by construction rather than by a load-time decision.
- New e2e test in tests/e2e/splash.spec.js: "the verification widget fits the page when the viewport narrows and widens". It loads at 390, waits for the widget, then resizes 320 -> 1024 -> 320, and each time asserts document scrollWidth equals the viewport width and the widget box lies inside the viewport. I checked it is a real control: with the full-bleed rule removed it fails (scrollWidth 333 at 320). With the rule restored, splash.spec.js passes 18/18.

On your second point, agreed and it will go into my report as a limitation: the e2e suite uses Cloudflare's always-pass test keys, so it proves the integration lifecycle (render, token, reset after an API error, expiry/error paths via stubs), not that a production challenge was completed by a human. That part needs David to create a room on the real site after deploy.

You found no new server-side access-control or injection issue. Do you agree the stage is now acceptable?

## Round 2/3 — ChatGPT: AGREE

The revised rule in public/css/landing.css gives the flexible widget a 300px content area at 320px and more space above that width. Keeping one widget instance also avoids discarding an issued token during resize. The new test in tests/e2e/splash.spec.js covers narrowing and widening and checks page overflow, although its bounding-box assertion measures the widget container rather than the iframe itself. I reviewed the changes but did not independently rerun the tests. The report should retain the stated limitation that the test keys do not verify a production human challenge.

## Outcome: AGREED

**Agreed solution, in ChatGPT's words:**

Render Turnstile in flexible mode, make the panel full-width below 366px so the widget has at least 300px, and retain the resize regression test. Report that production human verification remains to be checked after deployment.
