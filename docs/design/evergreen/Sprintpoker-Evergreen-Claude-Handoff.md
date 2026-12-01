# Sprintpoker: Evergreen design update

## Task for Claude

Implement the Evergreen visual redesign of the existing Sprintpoker landing page. Use this brief as the implementation specification. If the Evergreen mock-up is also attached, use it for visual direction, with the measurements and behaviour below taking precedence where necessary.

Work in the existing application and follow its repository instructions. Inspect the page, shared styles, component conventions and current form integration before editing. Deliver the implemented page, run the relevant existing checks and inspect the result at desktop and mobile sizes. Continue through implementation and verification without stopping at a proposal.

This is a presentation update to the landing page. Retain the existing room-creation flow, validation rules, API calls, field bindings, authentication, room expiry, navigation destinations, interest-registration action, analytics and Cloudflare Turnstile integration. Preserve any existing join-room route. Do not redesign the room or voting screens, add account requirements or change product behaviour.

## Design direction

A calm, premium light interface with a warm off-white canvas, deep forest-green text, emerald actions and pale mint accents. Use confident typography, generous space and a clear two-column hero. Planning cards give the product a recognisable identity without casino imagery. The room form is the primary interactive element; Sprint Suite is a secondary promotion.

Build the interface in HTML and CSS using the project's existing framework. Create the card artwork with CSS or a small local SVG, rather than using the mock-up as a page background. Reuse the current logo asset if one exists. Do not add a UI framework or animation dependency solely for this update.

## Design tokens

These are implementation values selected to reproduce the Evergreen direction, rather than sampled colours from the generated image.

| Token | Value | Use |
| --- | --- | --- |
| Canvas | `#FAFAF6` | Warm off-white page background |
| Surface | `#FFFFFF` | Room form and light cards |
| Forest | `#073D2B` | Headings and wordmark |
| Body | `#293D34` | Main supporting copy |
| Muted | `#56675E` | Secondary copy and placeholders |
| Emerald | `#087443` | Primary button and strong accents |
| Emerald hover | `#065C35` | Primary button hover |
| Mint | `#E2F4E8` | Eyebrow, icon tiles and promotion |
| Mint glow | `#D5EFDF` | Soft background accent |
| Border | `#D8E1DA` | Subtle surface dividers |
| Input border | `#84988B` | Clearly visible field boundaries |
| Input background | `#F8FAF8` | Input fill |
| Error | `#B42318` | Validation messages and error borders |

Use an 8px spacing rhythm, with 4px for small adjustments. Input and button corners: 10px. Form-panel corners: 24px. Promotion corners: 20px. Eyebrow: fully rounded. Form shadow: `0 12px 36px rgba(7, 61, 43, 0.08)`.

Use the existing sans-serif if suitable. Otherwise use `Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`, preferring a local font if available. Avoid introducing a remote font request just for this page. Main headline: weight 750 or nearest available bold, tight letter spacing around -0.035em, line height 1.06. Body: line height 1.5. Form controls: at least 16px text.

## Layout and content

### 1. Header

Use a 72px-tall light header with a subtle bottom border. Centre its contents within the same 1280px maximum width as the page. Place the small green diamond and existing `Sprintpoker` wordmark on the left. Place `part of Sprint Suite` and an outlined `Sign in` button on the right. Retain existing link targets. The sign-in action should be visually secondary to creating a room.

### 2. Hero

Use a centred container, maximum width 1280px, with horizontal page gutters of 24px and 56px top padding. On wide screens, use two columns with a 56px gap and proportions approximately `1.15fr 1fr`. Align both columns at the top. Keep the heading and form in the initial desktop view at ordinary viewport sizes; allow natural scrolling on shorter screens.

Left column, in this order:

- Small pale-mint eyebrow: `FREE PLANNING POKER`, 13px, semibold, with modest letter spacing.
- Main heading, on two lines where space allows: `Better estimates.` followed by `Shared understanding.` Use a responsive size from 40px to 64px. Do not use fixed line breaks that cause overflow on smaller screens.
- Supporting copy: `Free planning poker. No sign-up required.` Use 20px on desktop and 18px on mobile.
- Two compact facts with simple green outline icons: `Share one link in Teams` and `Rooms expire after 8 hours`. These describe sharing and expiry; they must not imply an automatic Microsoft Teams integration.
- Decorative fan of planning cards, described below, below the facts with approximately 32px of space.

Apply a very soft, static mint radial glow behind the hero, strongest behind the form and card artwork. Keep the canvas predominantly off-white. Avoid heavy gradients, animated backgrounds or glass effects.

### 3. Planning-card artwork

Create six overlapping white and pale-mint cards labelled `1`, `2`, `3`, `5`, `8`, `13`, with the `5` card slightly larger and in front. Use thin green outlines, rounded corners and restrained shadows. Approximate desktop artwork bounds: 560px wide by 250px tall, scaled to the available column width. The arrangement should look like a gentle fan, not a rigid grid. A small team icon on the front card is optional.

The cards are decorative: hide them from assistive technology and keep them out of the tab order. They are not selectable controls on this page. Do not use playing-card suits, chips or casino imagery. Preserve a clear visual gap between the artwork and the room form.

### 4. Room-creation panel

White surface, subtle border, 24px corners, soft shadow and 32px padding. Heading: `Start a room`, 32px bold forest green. Use the existing form and submit handler with the following visual order:

| Element | Label or copy | Treatment |
| --- | --- | --- |
| Room-name field | Label: `Room name`; example placeholder: `Sprint 42` | Full width, 52px minimum height |
| Name field | Label: `Your name`; placeholder: `Your name` | Same treatment |
| Human verification | Existing Cloudflare Turnstile widget | Genuine embedded widget, naturally sized |
| Primary submit | `Create room` with a small right-arrow icon | Full width, 52px minimum height, emerald fill, white text |

Use 8px between labels and controls, and 24px between field groups. Labels are visible above fields, 14px to 16px, semibold. Placeholder text must not replace the labels or become an actual default value. Keep all existing required or optional field rules.

Render the genuine Turnstile widget in its existing integration. Its success appearance in the mock-up is illustrative, not a UI state to hard-code. Never recreate its logo, success tick or verification state as decorative HTML. Do not scale, crop or restyle the widget's internal contents. Preserve token submission, expiry, errors and reset behaviour. Reserve sensible space to limit layout shifts and ensure its chosen supported size fits on narrow screens.

Preserve existing submission eligibility and validation behaviour. Add a visible loading state such as `Creating room...` while submitting, without changing the button's size; prevent duplicate submissions. Place errors next to the relevant field or in a clear form-level message. Keep entered values after an error. Retain the existing navigation after successful creation.

### 5. Three-step strip

Below the hero, add a restrained horizontal explanatory strip with three equally spaced items:

1. Plus icon: `Create a room`
2. Link icon: `Share the link`
3. Team icon: `Estimate together`

Use small pale-mint icon tiles and forest-green semibold labels. Thin mint connectors are optional. These are explanatory items, not extra buttons. Leave approximately 40px above and below this strip.

### 6. Sprint Suite promotion

Use one pale-mint banner below the strip, spanning the main container, with 24px to 32px padding. Keep it visually quieter than the form. Use:

- Heading: `Want retros, RAID logs and sprint signals too?`
- Supporting copy: `Sprint Suite: six tools, one login.`
- Existing action: `Register interest`

Use a 20px to 22px heading and 16px body text. The registration action should be a compact outlined green button so the full-width room-creation button remains the strongest action. Retain the existing destination or handler. Do not invent new product capabilities or pricing.

### 7. Footer

Below the promotion, add a quiet footer with 13px to 14px text:

`This page uses Cloudflare Turnstile to check you're human.`

Keep the existing `Privacy` and `License Terms` links and their destinations. Use adequate contrast and visible link styling. Allow the footer to wrap rather than truncating it.

## Responsive behaviour

| Width | Behaviour |
| --- | --- |
| 1024px and above | Two-column hero, 56px gap, horizontal facts when they fit, horizontal steps and promotion content |
| 768px to 1023px | Two balanced columns with a 32px gap, 24px panel padding, smaller headline and artwork; stack facts as needed |
| Below 768px | Single column in this order: header, hero introduction and facts, form, steps, Suite promotion, footer. Hide the large decorative card fan so room creation stays close to the introduction |
| 320px to 479px | 16px page gutters, 16px panel padding, headline approximately 36px to 40px, vertically stacked facts and steps; stack promotion content and action |

For a 320px viewport, use the existing widget's supported compact or flexible sizing as appropriate. If the current integration requires the normal 300px widget, adjust the panel's outer inset or padding so the whole widget fits; never clip or transform it. Keep input and button targets at least 44px high. No horizontal page scrolling.

On narrow screens, the header can hide the secondary `part of Sprint Suite` text to keep the wordmark and `Sign in` visible. Do not force a fixed page height or place key controls below an oversized illustration. Use content-driven sizing and allow normal vertical scrolling.

## Interaction and accessibility

- Use semantic header, main, sections, a single h1 and a real form. Associate labels, help and error text with their controls.
- Use existing validation and announce asynchronous submission failures. Expose loading state accessibly without removing the button's accessible name.
- Keep clear keyboard focus on links, inputs and buttons. Use a visible 2px emerald outline with a 3px offset where suitable.
- Verify text contrast of at least 4.5:1 for normal text and 3:1 for large text; verify clear control boundaries. If necessary, adjust colours slightly to meet these targets while retaining the palette.
- Use green plus descriptive text for state; never rely on colour alone. Decorative icons should not duplicate accessible labels.
- Use only short, subtle hover/focus transitions, approximately 120ms to 160ms. No continuous card animation. Respect reduced-motion preferences.

## Implementation and verification

Keep changes focused on this landing page and any reusable presentation components it actually needs. Reuse the existing styling approach and icon set. Keep assets local where practical. Scope new CSS so it does not unintentionally change authenticated pages or the poker room. Remove unused page styles introduced by the update.

Inspect the rendered page at 1440x900, 1024x768, 768x1024, 390x844 and 320x740. Check that the headline wraps naturally, the form remains easy to find, the real verification widget fits, and neither the banner nor decorative elements introduce overflow.

Use the existing test and build setup for relevant checks. Verify the actual create-room path, validation, pending state and API-error recovery in the available environment. Check the sign-in, interest, privacy and terms actions. Do not use a hard-coded Turnstile success state to claim the live flow passed. If a real verification interaction requires a human or credentials are unavailable, report exactly which part remains unverified.

After implementing, provide a concise summary of changed files, checks completed and any remaining limitation, plus desktop and mobile screenshots if the environment supports them. Do not deploy, commit or push unless separately requested.

## Acceptance checklist

- [ ] The page clearly matches Evergreen: off-white, forest green, mint, soft white panel and restrained card artwork.
- [ ] The exact hero, form, facts, steps and Suite copy above are present.
- [ ] Creating a room is the strongest visual action; signing in remains optional.
- [ ] Existing routes, validation, handlers and backend behaviour remain connected.
- [ ] Turnstile is the genuine functioning widget with its existing lifecycle preserved.
- [ ] Desktop, tablet and narrow mobile layouts have been inspected for wrapping and overflow.
- [ ] Keyboard operation, focus, contrast and form errors have been checked.
- [ ] Relevant existing checks pass, or any blocker is clearly reported.
