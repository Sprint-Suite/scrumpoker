const { test, expect } = require('@playwright/test');
const { hostInNewContext, joinAsGuest } = require('./helpers/createRoom');

const roomName = 'multi-user-room';

test('facilitator, voter, and observer room state stays synchronized', async ({ browser }) => {
  const host = await hostInNewContext(browser, { room: roomName, name: 'Alice' });
  const voterGuest = await joinAsGuest(browser, host.inviteUrl, 'Bob');
  const observerGuest = await joinAsGuest(browser, host.inviteUrl, 'Carol');
  const facilitator = host.page;
  const voter = voterGuest.page;
  const observer = observerGuest.page;

  try {
    await expect(facilitator.locator('#room-display')).toContainText(roomName);
    await expect(facilitator.locator('#user-greeting')).toHaveText('Joined as Alice');
    await facilitator.locator('.participant-row').filter({ hasText: 'Carol' })
      .locator('.participant-role-select').selectOption('Observer');
    await expect(observer.locator('#observer-message')).toBeVisible();
    await expect(observer.locator('button.vote-card[data-value="8"]')).toBeDisabled();

    await expect(facilitator.locator('#invite-menu-button')).toBeVisible();
    await expect(facilitator.locator('#end-session-button')).toBeVisible();
    await expect(voter.locator('#invite-menu-button')).toBeHidden();
    await expect(voter.locator('#end-session-button')).toBeHidden();
    await expect(observer.locator('#invite-menu-button')).toBeHidden();
    await expect(observer.locator('#end-session-button')).toBeHidden();

    for (const roomPage of [facilitator, voter, observer]) {
      await expect(roomPage.locator('#participants-list')).toContainText('Alice');
      await expect(roomPage.locator('#participants-list')).toContainText('Bob');
      await expect(roomPage.locator('#participants-list')).toContainText('Carol');
    }


    await facilitator.locator('button.vote-card[data-value="5"]').click();
    await voter.locator('button.vote-card[data-value="8"]').click();
    await expect(facilitator.locator('button.vote-card[data-value="5"]')).toHaveClass(/selected/);
    await expect(voter.locator('button.vote-card[data-value="8"]')).toHaveClass(/selected/);

    await facilitator.locator('#show-votes-button').click();

    for (const roomPage of [facilitator, voter, observer]) {
      await expect(roomPage.locator('#vote-summary')).toBeVisible();
      await expect(roomPage.locator('#average-vote')).toHaveText('6.5');
      await expect(roomPage.locator('#ordered-votes-list')).toContainText('Alice');
      await expect(roomPage.locator('#ordered-votes-list')).toContainText('Bob');
      await expect(roomPage.locator('#ordered-votes-list')).toContainText('8');
      await expect(roomPage.locator('#ordered-votes-list')).toContainText('5');
    }

    // Revealed participant cards must render the vote value, not the deck back.
    const bobVoteFace = facilitator.locator('.participant-row').filter({ hasText: 'Bob' })
      .locator('.participant-vote .card-face', { hasText: '8' });
    await expect(bobVoteFace).toHaveCount(1);
    const bobVoteRendering = await bobVoteFace.evaluate((el) => {
      const style = getComputedStyle(el);
      return { color: style.color, backgroundImage: style.backgroundImage };
    });
    expect(bobVoteRendering.backgroundImage).toBe('none');
    expect(bobVoteRendering.color).not.toMatch(/,\s*0\)$/);

    await expect(facilitator.locator('#start-next-round-button')).toBeVisible();
    await expect(voter.locator('#start-next-round-button')).toBeHidden();
    await expect(observer.locator('#start-next-round-button')).toBeHidden();

    await facilitator.locator('#start-next-round-button').click();

    for (const roomPage of [facilitator, voter, observer]) {
      await expect(roomPage.locator('#vote-summary')).toBeHidden();
      await expect(roomPage.locator('#ordered-votes')).toBeHidden();
      await expect(roomPage.locator('#round-status')).toHaveText('Open');
      await expect(roomPage.locator('button.vote-card[data-value="5"]')).not.toHaveClass(/selected/);
      await expect(roomPage.locator('button.vote-card[data-value="8"]')).not.toHaveClass(/selected/);
    }

    await facilitator.locator('button.vote-card[data-value="3"]').click();
    await voter.locator('button.vote-card[data-value="5"]').click();
    await facilitator.locator('#show-votes-button').click();

    for (const roomPage of [facilitator, voter, observer]) {
      await expect(roomPage.locator('#vote-summary')).toBeVisible();
      await expect(roomPage.locator('#average-vote')).toHaveText('4.0');
    }

    await facilitator.locator('#reset-votes-button').click();

    for (const roomPage of [facilitator, voter, observer]) {
      await expect(roomPage.locator('#vote-summary')).toBeHidden();
      await expect(roomPage.locator('#ordered-votes')).toBeHidden();
    }
    await expect(voter.locator('button.vote-card[data-value="8"]')).not.toHaveClass(/selected/);

    const carolRow = facilitator.locator('.participant-row').filter({ hasText: 'Carol' });
    await carolRow.locator('.participant-role-select').selectOption('Voter');

    await expect(observer.locator('.participant-row').filter({ has: observer.locator('.is-current-user') })
      .locator('.participant-role')).toHaveText('(Voter)');
    await expect(observer.locator('#observer-message')).toBeHidden();
    await expect(observer.locator('button.vote-card[data-value="?"]')).toBeEnabled();

    await observer.locator('button.vote-card[data-value="?"]').click();
    await expect(observer.locator('button.vote-card[data-value="?"]')).toHaveClass(/selected/);

    await facilitator.locator('#end-session-button').click();
    await expect(facilitator.locator('#end-session-modal')).toBeVisible();
    await facilitator.locator('#cancel-end-session-button').click();
    await expect(facilitator.locator('#end-session-modal')).toBeHidden();

    await facilitator.locator('#end-session-button').click();
    await facilitator.locator('#confirm-end-session-button').click();

    for (const roomPage of [facilitator, voter, observer]) {
      await expect(roomPage.locator('#join-section')).toBeVisible();
      await expect(roomPage.locator('#join-error')).toHaveText('Session ended by facilitator.');
    }
  } finally {
    await Promise.all([host, voterGuest, observerGuest].map(({ context }) => context.close()));
  }
});

test('voter automatically rejoins after a transient disconnect', async ({ browser }) => {
  const host = await hostInNewContext(browser, { room: roomName, name: 'Alice' });
  const context = await browser.newContext();
  const sockets = [];
  const page = await context.newPage();
  await page.routeWebSocket(/\/ws/, (ws) => { sockets.push(ws); ws.connectToServer(); });
  await page.goto(host.inviteUrl);
  await page.fill('#join-name-input', 'Bob');
  await page.click('#join-button');
  await expect(page.locator('#poker-room-section')).toBeVisible();
  const guest = { context, page };
  const facilitator = host.page;
  const voter = guest.page;

  try {
    await expect(voter.locator('#user-greeting')).toHaveText('Joined as Bob');

    await sockets[0].close({ code: 1001 });
    await expect(voter.locator('#connection-status')).toHaveText('Reconnecting...');
    await expect(voter.locator('#connection-status')).toHaveText('Connected', { timeout: 12000 });
    await expect(voter.locator('#poker-room-section')).toBeVisible();
    expect(sockets).toHaveLength(2);
    await expect(voter.locator('#room-display')).toContainText(roomName);
    await expect(voter.locator('#user-greeting')).toHaveText('Joined as Bob');
    await expect(facilitator.locator('#participants-list')).toContainText('Bob');
  } finally {
    await Promise.all([host, guest].map(({ context }) => context.close()));
  }
});
