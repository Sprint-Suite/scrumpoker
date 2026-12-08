# How-to section on the Sprintpoker home page

Date: 2026-12-08. Status: approved by David. The copy is final.

## Shared decisions (all three free tools)

This is one of three sibling changes. Sprintplan, Sprintpoker and Sprintretro each carry their own copy of this document in their own repo. The design-final TagTeam debate covering all three is in the plan repo: `docs/debates/2026-12-08-design-final-unsigned-how-to-sections-on-the-plan.md`.

- **Intent:** promote the free tools and build the brand ahead of paid tools later. Each tool's home page promotes itself. Bylined guides from interviews with David are a separate, parked project.
- **Approach (chosen by David):** one unsigned how-to section on the existing home page. The alternatives were a separate guide page (deferred) and wording fixes only (too thin).
- **Non-goals:** no new pages or URLs, no byline, no restyle, titles and H1s unchanged, no new HowTo or FAQ schema.
- **Anti-goals:** never describe a feature the tool lacks, and never write it as David's first-hand experience.
- **Placement and markup:** after "How it works", before "What is…"/FAQ/"More free tools". Markup is `<section class="lp-about" aria-labelledby="howto-title">`, an `<h2 id="howto-title">`, a lead `<p>`, an `<ol class="lp-howto">` of `<li><strong>Lead.</strong> text</li>`, then the closing paragraph(s).
- **Measurement:** record a Search Console baseline (queries, impressions and clicks over 28 days) in the PR before deploy, and compare it after indexing. No ranking gain is promised.
- **Delivery:** one PR per repo. Run the repo's gate and the splash e2e tests, take headless screenshots at 1280 and 375 px wide, and run one TagTeam stage-review across the three PRs. David deploys, then Claude verifies the live page.

## Sprintpoker: copy

Planning poker is a popular way for Scrum and Agile teams to size backlog items in story points. Everyone estimates in private and reveals at the same moment, which reduces anchoring on the first or loudest voice.

1. **Prepare the stories.** The Product Owner brings stories refined enough to discuss.
2. **Agree a reference story.** Pick a small, well-understood story the team calls a 2 or a 3, and size everything else relative to it.
3. **Read and question.** The Product Owner reads the story. The team asks questions until they understand the scope, not until every detail is settled.
4. **Vote in private.** Everyone picks a card at the same time. Use ? when you can't estimate yet.
5. **Reveal and hear the extremes.** The Facilitator reveals all votes together. If they differ, the highest and lowest voters explain their reasoning, because they have often spotted something the others missed.
6. **Re-vote and move on.** Vote again until the estimates are close enough to agree, then record the number. Timebox each story. One that won't converge usually needs splitting.

**Why Fibonacci?** The gaps grow with size (5, 8, 13) because bigger work is less certain, so arguing over 8 versus 9 is false precision. A 13 is a good prompt to ask whether the story could be split before it enters a sprint.

Sprintpoker handles the voting and the reveal. The Facilitator creates a room and shares one link, each voter picks a card from the Fibonacci deck (0 to 13, plus ?) in private, and the Facilitator reveals all the votes at once.

## Sprintpoker: wording and metadata

| Site | Field | Now | Proposed |
|---|---|---|---|
| Poker | meta/OG/Twitter/JSON-LD description | "Free online planning poker for Scrum teams. …" | "Free online planning poker for Scrum and Agile teams. …" (rest unchanged) |

Also: a `favicon.ico` (16, 32 and 48 px, rendered from `public/favicon.svg`), linked before the SVG icon. Poker's existing FAQPage markup stays as it is.

## Build task


**Files:**
- Modify: `public/index.html`: add the section after the `lp-steps` ("How it works") section and before `lp-faq`. Include the "Why Fibonacci?" paragraph and the closing paragraph. In all four description strings (meta, og, twitter, JSON-LD), change `for Scrum teams.` to `for Scrum and Agile teams.`. Add `<link rel="icon" href="/favicon.ico" sizes="32x32">` before the SVG icon link.
- Create: `public/favicon.ico`: 16, 32 and 48 px PNG-in-ICO rendered from `public/favicon.svg` (the same method as plan PR #64).
- Modify: `public/css/landing.css`: style the section to match `.lp-steps`/`.lp-faq` (the H2 size rule on line 114 is extended to `.lp-about h2`).
- Test: `tests/http-app.test.js`, `tests/e2e/splash.spec.js`

- [ ] **Step 1: Write the failing tests.** In `http-app.test.js`, `test('GET /favicon.ico serves the icon')` asserts a 200 status and `content-type` matching `/icon/`. In `splash.spec.js`, `test('the splash shows the planning poker how-to and every description names Scrum and Agile teams')` asserts that the heading `How to run planning poker` is visible. It also asserts that the meta description, og:description, twitter:description and the JSON-LD WebApplication `description` each contain `for Scrum and Agile teams.`.
- [ ] **Step 2: Run** `npm test` and `npx playwright test tests/e2e/splash.spec.js`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run** `npm test` and the splash spec. Expected: all pass.
- [ ] **Step 5: Screenshot** at 1280 and 375 px wide, and check Review Focus 1 and 3.
- [ ] **Step 6: Commit:** `feat(seo): planning poker how-to section, Agile wording, favicon.ico`.

