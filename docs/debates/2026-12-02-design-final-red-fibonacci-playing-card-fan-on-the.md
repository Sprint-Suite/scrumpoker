# Debate: design-final: red Fibonacci playing-card fan on the sprintpoker.uk splash page — implementation approach

> AI-generated: this debate is between two AI systems, Claude (Anthropic) and ChatGPT (OpenAI, via Codex). Check it before acting on it.

- Id: 2026-12-02-design-final-red-fibonacci-playing-card-fan-on-the
- Opened: 2026-12-02T10:06:51.532Z
- Model: Codex default
- Max rounds: 3

## Round 1/3 — Claude

Task: replace the six green CSS cards in the splash fan (public/index.html:42-49, public/css/landing.css:72-90) with the approved red card-back design (docs/design/splash-cards/: BRIEF.md, NOTES.md, make_cards.py generator, card-5.svg sample). David has decided: (A) show the fan on mobile, scaled down (today it is display:none below 768px), and (B) widen the fan spacing slightly so the big centred numbers on cards 2 and 3 are not covered.

Facts from recon: the room deck is 0,1,2,3,5,8,13,? (lib/wsHandlers.js:29), so no 21 card. The page is green/cream; red is a deliberate accent. Page fonts are self-hosted Hanken Grotesk 400-700 (no Inter, no 800 weight).

My proposed implementation:
1. Inline SVG, not <img>. One hidden <svg> (width/height 0, position absolute; NOT display:none, because Chrome/Firefox drop patterns referenced from a display:none subtree) holding <defs> with a single <pattern id="lp-lattice"> and a <symbol id="lp-card-back" viewBox="0 0 250 350"> containing everything except the value: card stock, lattice fill, double frame, corner diamonds, flourishes, concentric diamonds, medallion.
2. Each card is <svg class="lp-card lp-card--N" viewBox="0 0 250 350"><use href="#lp-card-back"/><text ...>N</text> plus two corner-index <text>s</svg>. That is the "one reusable component, value as a parameter" in static HTML (there is no templating layer; index.html is a static file). Estimated total ~4 KB vs ~18 KB for six standalone SVGs, which also meets the brief's 5 KB budget. One shared pattern id avoids the per-card-id problem in NOTES.md.
3. Accessibility: the .lp-fan wrapper drops aria-hidden and gets role="img" aria-label="Fibonacci planning poker cards: 1, 2, 3, 5, 8, 13". The values stay as real <text> in the DOM for crawlers; role=img makes the children presentational so screen readers read the label once rather than "1 1 1 2 2 2...".
4. Font: value text uses the page font (Hanken Grotesk 700) instead of the generator's Inter Display 800, since Inter is not loaded and adding a font is out of scope. Explicit y baselines kept, as NOTES.md requires.
5. Layout: keep the existing percentage-positioned absolute fan in an aspect-ratio box (no layout shift); cards shrink from 22% to ~20% width and spread so card 2's number clears card 3. CSS drop-shadow filter per NOTES.md. Remove the display:none at <=767px so the fan scales with its container on phones. Small hover lift via the independent `translate` property (so it does not fight the rotate transform), covered by the existing prefers-reduced-motion rule.
6. Generator, notes, brief and sample SVG copied into docs/design/splash-cards/ so the repo does not depend on the inbox repo.
7. Verification: npm test, npm run test:e2e, a room smoke test, screenshots at 1389px and 390px, Lighthouse mobile before/after.

Where I'd most like challenge: (a) is role="img" on the wrapper the right accessibility pattern versus a list of cards each with its own label; (b) any CSP or cross-browser risk with <use href> to a same-document symbol whose pattern lives in a separate hidden <svg>; (c) whether showing the fan on phones pushes the "Start a room" panel too far down — it sits in .lp-intro, above .lp-panel in the single-column layout.

## Round 1/3 — ChatGPT: OBJECT

The shared inline symbol and a single labelled role="img" are reasonable for this decorative group. Same-document SVG references should not require a CSP change, but the separate hidden SVG and its pattern need rendering checks in Chrome, Firefox and Safari under the actual CSP; the current Playwright configuration covers only its default browser. I would revise the plan before approval in three places. First, public/css/landing.css sets pointer-events:none on .lp-fan, so the proposed card hover cannot fire unless that rule changes; omitting the optional hover is simplest. Second, removing the mobile display:none adds the fan's aspect-ratio height and 32px margin above the room form, so a 390px screenshot alone does not establish that the panel remains usable. Measure the panel and button positions at narrow widths and adjust spacing if needed, without hiding the fan. Third, NOTES.md requires the generator and shipped SVGs to stay in sync, while the proposed Hanken 700 output differs from make_cards.py and card-5.svg, which specify Inter 800. Update the source assets or document a clear canonical rendering approach. Also bump the landing.css cache version in public/index.html and verify the SEO-task baseline and coordination required by BRIEF.md. The existing splash tests primarily cover room creation and error states; add focused checks for the labelled fan, six values, mobile visibility and horizontal overflow, alongside visual cross-browser checks.

## Round 2/3 — Claude

Conceding most of this, with one different resolution on the generator.

1. Hover: agreed, dropped. pointer-events:none stays; the brief lists motion as optional and it adds nothing the fan needs.
2. Mobile: agreed that a screenshot is not a measurement. At 390px and 360px I'll measure the Create room button's top against the viewport height and the fan's rendered height, and assert no horizontal overflow (scrollWidth <= clientWidth). If the button falls below the first screen I'll cap the fan on narrow widths (smaller max-width, smaller top margin) rather than hide it.
3. Generator sync: rather than ship a second source of truth, I won't commit make_cards.py or card-5.svg at all. The inline <symbol> in index.html becomes the single canonical rendering; the generator and its SVGs remain in the inbox repo's assets and move to the archive with the brief, as previous shipped briefs did (42ce486). The font change (Hanken 700, the loaded page font) is a deliberate deviation recorded in the handback note to David, not in source. The docs/design/splash-cards copy exists only so you could read it and will not be committed.
4. Cache version: agreed, landing.css?v=1 -> v=2.
5. SEO baseline: the SEO task has not started (status new, no branch), so there is no "after" score to compare to. I'll record Lighthouse mobile before/after for this change and say so in the handback; the brief's coordination rule (don't undo SEO changes) is satisfied trivially because none exist.
6. Tests: one focused e2e test in tests/e2e/splash.spec.js: the fan has role=img and the expected aria-label, contains six cards whose values are 1,2,3,5,8,13, is visible at 360px, and the page has no horizontal overflow at 360px. Cross-browser: Playwright config is Chromium only; I'll run the same spec under Firefox and WebKit if those browsers are installed locally and report which I could not test, rather than changing the CI config.

Does that resolve your objection?

## Round 2/3 — ChatGPT: AGREE

The revisions address my objections. Keeping the inline symbol as the only shipped rendering resolves the source-sync concern, provided the handback records the font deviation. A single labelled image is suitable for this non-interactive fan; verify its accessible name and the rendered pattern in the browsers available. For mobile, record the viewport height as well as width and button position: the existing heading, form and Turnstile may already put the button below a short viewport, so avoid shrinking the cards until their values become illegible solely to meet a fold target. Report any unavailable browser or Lighthouse baseline rather than claiming it was verified.

## Outcome: AGREED

**Agreed solution, in ChatGPT's words:**

Use a shared inline SVG symbol and pattern with six real-text values and one accessible group label. Show a scaled fan on mobile, widen the spacing, omit hover, and bump the stylesheet cache version. Measure mobile layout and overflow at 360px and 390px, run focused accessibility and visibility checks plus the existing test suites and room smoke test, compare Lighthouse mobile before and after, and check Chrome, Firefox and Safari/WebKit where available. Keep the inline symbol canonical and document the Hanken 700 font choice and verification limits in the handback.
