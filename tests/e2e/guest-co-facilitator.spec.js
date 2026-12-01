const { test, expect } = require('@playwright/test');
const { hostInNewContext, joinAsGuest } = require('./helpers/createRoom');

const guestRoleSelect = (member) =>
  member.page.locator('.participant-row').filter({ hasText: 'Guest' }).locator('.participant-role-select');

test('a guest granted Facilitator runs the room after the facilitator leaves', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'guest-cf-room', name: 'Alice' });
  const guest = await joinAsGuest(browser, member.inviteUrl, 'Guest');
  try {
    await guest.page.locator('button.vote-card[data-value="5"]').click();
    await expect(guest.page.locator('#show-votes-button')).toBeHidden();

    await guestRoleSelect(member).selectOption('Facilitator');
    await expect(guest.page.locator('#show-votes-button')).toBeVisible();

    await member.context.close();

    await guest.page.click('#show-votes-button');
    await expect(guest.page.locator('#average-vote')).toHaveText('5.0');
    await guest.page.click('#start-next-round-button');
    await expect(guest.page.locator('#round-status')).toHaveText('Open');

    await guest.page.click('#invite-menu-button');
    await expect(guest.page.locator('#copy-invite-link-button')).toBeVisible();
  } finally {
    await guest.context.close();
    await member.context.close().catch(() => {});
  }
});

test('a guest facilitator is demoted and loses the controls', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'guest-cf-demote', name: 'Alice' });
  const guest = await joinAsGuest(browser, member.inviteUrl, 'Guest');
  try {
    await guestRoleSelect(member).selectOption('Facilitator');
    await expect(guest.page.locator('#facilitator-controls')).toBeVisible();
    await expect(guest.page.locator('#end-session-button')).toBeVisible();

    await guestRoleSelect(member).selectOption('Voter');
    await expect(guest.page.locator('#facilitator-controls')).toBeHidden();
    await expect(guest.page.locator('#end-session-button')).toBeHidden();
    await expect(guest.page.locator('#invite-menu-button')).toBeHidden();
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});

test('a guest facilitator who refreshes is still Facilitator', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'guest-cf-reload', name: 'Alice' });
  const guest = await joinAsGuest(browser, member.inviteUrl, 'Guest');
  try {
    await guestRoleSelect(member).selectOption('Facilitator');
    await expect(guest.page.locator('#show-votes-button')).toBeVisible();

    await guest.page.reload();
    await expect(guest.page.locator('#poker-room-section')).toBeVisible();
    await expect(guest.page.locator('#show-votes-button')).toBeVisible();
    await expect(member.page.locator('.participant-row').filter({ hasText: 'Guest' })).toHaveCount(1);
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});

test('a second tab with the same session replaces the first', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'guest-cf-replace', name: 'Alice' });
  const guest = await joinAsGuest(browser, member.inviteUrl, 'Guest');
  try {
    const stored = await guest.page.evaluate(() => sessionStorage.getItem('scrumPokerGuest'));
    expect(stored).not.toBeNull();

    const second = await guest.context.newPage();
    await second.addInitScript((value) => sessionStorage.setItem('scrumPokerGuest', value), stored);
    await second.goto(member.inviteUrl);

    await expect(second.locator('#poker-room-section')).toBeVisible();
    await expect(guest.page.locator('#join-error')).toHaveText('This session continued in another tab or window.');
    await expect(guest.page.locator('#join-button')).toBeEnabled();
    await expect(member.page.locator('.participant-row').filter({ hasText: 'Guest' })).toHaveCount(1);
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});

test('a refresh into a room that has closed shows the join form with the closed-or-busy message', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'guest-cf-closed', name: 'Alice' });
  const guest = await joinAsGuest(browser, member.inviteUrl, 'Guest');
  try {
    const stored = await guest.page.evaluate(() => sessionStorage.getItem('scrumPokerGuest'));
    await member.page.click('#end-session-button');
    await member.page.click('#confirm-end-session-button');
    await expect(member.page.locator('#join-section')).toBeVisible();

    const fresh = await guest.context.newPage();
    await fresh.addInitScript((value) => sessionStorage.setItem('scrumPokerGuest', value), stored);
    await fresh.goto(member.inviteUrl);
    await expect(fresh.locator('#join-section')).toBeVisible({ timeout: 5000 });
    await expect(fresh.locator('#join-error')).toContainText('may have closed, or the server is busy');
    await expect(fresh.locator('#join-button')).toBeEnabled();
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});

test('after being replaced, a manual Join is a new guest and does not displace the newer tab', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'guest-cf-rejoin', name: 'Alice' });
  const guest = await joinAsGuest(browser, member.inviteUrl, 'Guest');
  try {
    const stored = await guest.page.evaluate(() => sessionStorage.getItem('scrumPokerGuest'));
    const newer = await guest.context.newPage();
    await newer.addInitScript((value) => sessionStorage.setItem('scrumPokerGuest', value), stored);
    await newer.goto(member.inviteUrl);
    await expect(newer.locator('#poker-room-section')).toBeVisible();
    await expect(guest.page.locator('#join-error')).toHaveText('This session continued in another tab or window.');

    await guest.page.fill('#join-name-input', 'Guest2');
    await guest.page.click('#join-button');
    await expect(guest.page.locator('#poker-room-section')).toBeVisible();
    await expect(member.page.locator('.participant-row').filter({ hasText: 'Guest' })).toHaveCount(2);
    await expect(newer.locator('#join-error')).toBeHidden();
    await expect(newer.locator('#poker-room-section')).toBeVisible();
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});
