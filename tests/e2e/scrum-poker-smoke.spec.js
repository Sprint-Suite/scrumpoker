const { test, expect } = require('@playwright/test');
const { createRoom } = require('./helpers/createRoom');
const { expectResultsInVoteColumn } = require('./helpers/layout');

test('host creates a room, votes, reveals', async ({ page }) => {
  await createRoom(page, { room: 'planning', name: 'Alice' });

  await expect(page.locator('#connection-status')).toHaveText('Connected');
  await expect(page.locator('#room-display')).toContainText('planning');
  await expect(page.locator('#user-greeting')).toHaveText('Joined as Alice');
  await expect(page.locator('.participant-row .participant-role')).toHaveText('(Facilitator)');
  await expect(page.locator('#participants-list')).toContainText('Alice (You)');

  await page.locator('button.vote-card[data-value="5"]').click();
  await expect(page.locator('button.vote-card[data-value="5"]')).toHaveClass(/selected/);

  await page.click('#show-votes-button');
  await expect(page.locator('#vote-summary')).toBeVisible();
  await expect(page.locator('#average-vote')).toHaveText('5.0');
  await expect(page.locator('#ordered-votes-list')).toContainText('Alice');
  await expect(page.locator('#ordered-votes-list')).toContainText('5');
  await expectResultsInVoteColumn(page);
});
