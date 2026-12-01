const { test, expect } = require('@playwright/test');
const { createRoom, waitForTurnstile } = require('./helpers/createRoom');

const ownRow = (page) => page.locator('.participant-row').filter({ has: page.locator('.is-current-user') });

async function expectFacilitator(page) {
  await expect(ownRow(page).locator('.participant-role')).toHaveText('(Facilitator)');
  await expect(page.locator('#facilitator-controls')).toBeVisible();
}

test('create a room and land as Facilitator', async ({ page }) => {
  await createRoom(page, { room: 'Sprint 42', name: 'Host' });
  await expect(page.locator('#room-display')).toContainText('Sprint 42');
  await expect(ownRow(page).locator('.participant-name')).toHaveText('Host (You)');
  await expectFacilitator(page);
});

test('create button is disabled while creating', async ({ page }) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/rooms', async (route) => { await held; await route.continue(); });
  await page.goto('/');
  await page.fill('#room-name-input', 'Sprint 42');
  await page.fill('#host-name-input', 'Host');
  await waitForTurnstile(page);
  await page.click('#create-room-button');
  await expect(page.locator('#create-room-button')).toBeDisabled();
  release();
  await expect(page.locator('#poker-room-section')).toBeVisible();
});

test('host refresh keeps Facilitator', async ({ page }) => {
  await createRoom(page);
  await expectFacilitator(page);
  await page.reload();
  await expect(page.locator('#poker-room-section')).toBeVisible();
  await expectFacilitator(page);
});

test('host reopens the room in a fresh tab of the same context and is Facilitator', async ({ page, context }) => {
  const { inviteUrl } = await createRoom(page);
  await expectFacilitator(page);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(inviteUrl);
  expect(await reopened.evaluate(() => sessionStorage.length)).toBe(0);
  await expect(reopened.locator('#join-name-input')).toBeVisible();
  await reopened.fill('#join-name-input', 'Host');
  await reopened.click('#join-button');
  await expect(reopened.locator('#poker-room-section')).toBeVisible();
  await expectFacilitator(reopened);
});

test('invite link from Share joins a second browser as Voter', async ({ page, context, browser }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await createRoom(page);
  await page.click('#invite-menu-button');
  await page.click('#copy-invite-link-button');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/\/join\?token=[0-9a-f]{32}$/);

  const other = await browser.newContext();
  try {
    const guest = await other.newPage();
    await guest.goto(copied);
    await guest.fill('#join-name-input', 'Guest');
    await guest.click('#join-button');
    await expect(ownRow(guest).locator('.participant-role')).toHaveText('(Voter)');
    await expect(guest.locator('#facilitator-controls')).toBeHidden();
  } finally {
    await other.close();
  }
});

test('hostKey travels only in the login frame body, never in a URL', async ({ page }) => {
  const socketUrls = [];
  const loginFrames = [];
  page.on('websocket', (ws) => {
    socketUrls.push(ws.url());
    ws.on('framesent', ({ payload }) => {
      const frame = JSON.parse(payload);
      if (frame.type === 'login') loginFrames.push(frame);
    });
  });

  await createRoom(page);
  const hostKey = await page.evaluate(() => JSON.parse(localStorage.getItem('scrumPokerHost')).hostKey);
  expect(hostKey).toMatch(/^[0-9a-f]{32}$/);
  expect(page.url()).not.toContain(hostKey);
  expect(page.url()).toMatch(/\/join\?token=[0-9a-f]{32}$/);

  await expect.poll(() => loginFrames.length).toBeGreaterThan(0);
  expect(loginFrames[0].payload.hostKey).toBe(hostKey);
  expect(socketUrls.length).toBeGreaterThan(0);
  for (const url of socketUrls) expect(url).not.toContain(hostKey);
});
