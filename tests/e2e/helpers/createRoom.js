const { expect } = require('@playwright/test');

async function waitForTurnstile(page) {
  await expect(page.locator('[name="cf-turnstile-response"]')).not.toHaveValue('', { timeout: 15000 });
}

// Creates a room from the splash page and lands on it as the host.
async function createRoom(page, { room = 'Sprint 42', name = 'Host' } = {}) {
  await page.goto('/');
  await page.fill('#room-name-input', room);
  await page.fill('#host-name-input', name);
  await waitForTurnstile(page);
  await page.click('#create-room-button');
  await page.waitForURL(/\/join\?token=[0-9a-f]{32}$/);
  await expect(page.locator('#poker-room-section')).toBeVisible();
  const shareToken = new URL(page.url()).searchParams.get('token');
  const inviteUrl = new URL(`/join?token=${shareToken}`, page.url()).toString();
  return { shareToken, inviteUrl };
}

// Opens the invite link in a fresh browser context and joins as a guest.
async function joinAsGuest(browser, inviteUrl, name) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(inviteUrl);
  await page.fill('#join-name-input', name);
  await page.click('#join-button');
  await expect(page.locator('#poker-room-section')).toBeVisible();
  return { context, page };
}

// Creates a room as host in a fresh browser context.
async function hostInNewContext(browser, options) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const room = await createRoom(page, options);
  return { context, page, ...room };
}

module.exports = { createRoom, waitForTurnstile, joinAsGuest, hostInNewContext };
