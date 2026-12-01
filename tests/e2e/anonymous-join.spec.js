const { test, expect } = require('@playwright/test');
const { createRoom } = require('./helpers/createRoom');
const { expectResultsInVoteColumn } = require('./helpers/layout');

// The host creates a room and shares its link; a second person joins as a guest,
// can vote, but cannot facilitate.
test('guest joins via share link, votes, and cannot facilitate', async ({ page, browser }) => {
  const { shareToken, inviteUrl } = await createRoom(page, { room: 'anon-room', name: 'Alice' });
  expect(shareToken).toMatch(/^[0-9a-f]{32}$/);

  // A second browser context joins via the link.
  const anonCtx = await browser.newContext();
  const anon = await anonCtx.newPage();
  try {
    await anon.goto(inviteUrl);
    await anon.fill('#join-name-input', 'Guest');
    await anon.click('#join-button');

    // The anonymous guest is in the room and can vote.
    await expect(anon.locator('#poker-room-section')).toBeVisible();
    await expect(anon.locator('#room-display')).toHaveText('Room: anon-room');
    await anon.locator('button.vote-card[data-value="8"]').click();
    await expect(anon.locator('button.vote-card[data-value="8"]')).toHaveClass(/selected/);

    // The anonymous page exposes NO facilitator controls.
    await expect(anon.locator('#show-votes-button')).toBeHidden();
    await expect(anon.locator('#reset-votes-button')).toBeHidden();
    await expect(anon.locator('#end-session-button')).toBeHidden();
    await expect(anon.locator('#invite-menu-button')).toBeHidden();

    // The facilitator sees the guest and can reveal; the guest's vote surfaces.
    await expect(page.locator('#participants-list')).toContainText('Guest');
    await page.click('#show-votes-button');
    await expect(anon.locator('#vote-summary')).toBeVisible();
    await expect(anon.locator('#average-vote')).toHaveText('8.0');
    await expect(anon.locator('#ordered-votes')).toBeVisible();
    await expectResultsInVoteColumn(anon);

    // A reset flips the guest's cards face-down before the new round opens.
    await page.click('#reset-votes-button');
    await expect(anon.locator('.vote-card .card-inner.is-face-down').first()).toBeAttached();
    await expect(anon.locator('#round-status')).toHaveText('Open');
    await expect(anon.locator('button.vote-card.selected')).toHaveCount(0);
  } finally {
    await anonCtx.close();
  }
});

test('a closed/invalid share link shows a friendly error and joins no room', async ({ browser }) => {
  const anonCtx = await browser.newContext();
  const anon = await anonCtx.newPage();
  try {
    await anon.goto('/join?token=deadbeefdeadbeefdeadbeefdeadbeef');
    await anon.fill('#join-name-input', 'Nobody');
    await anon.click('#join-button');

    await expect(anon.locator('#join-error')).toBeVisible();
    await expect(anon.locator('#join-error')).toContainText(/closed|invalid/i);
    await expect(anon.locator('#poker-room-section')).toBeHidden();
  } finally {
    await anonCtx.close();
  }
});
