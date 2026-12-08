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
  await expect(page.locator('#create-room-button')).toHaveText('Creating room...');
  await expect(page.locator('#create-room-button')).toHaveAttribute('aria-busy', 'true');
  release();
  await expect(page.locator('#poker-room-section')).toBeVisible();
});

test('a failed create shows the error, keeps the entries and re-enables Create room', async ({ page }) => {
  await page.route('**/api/rooms', (route) => route.fulfill({
    status: 429, contentType: 'application/json', body: '{"error":"rate_limited"}',
  }));
  await page.goto('/');
  await page.fill('#room-name-input', 'Sprint 42');
  await page.fill('#host-name-input', 'Host');
  await waitForTurnstile(page);
  await page.click('#create-room-button');
  await expect(page.locator('#create-error')).toHaveText("You've created a lot of rooms recently. Try again later.");
  await expect(page.locator('#room-name-input')).toHaveValue('Sprint 42');
  await expect(page.locator('#host-name-input')).toHaveValue('Host');
  await expect(page.locator('#create-room-button')).toHaveText('Create room');
  await expect(page.locator('#create-room-button')).toBeEnabled();
});

test('the verification widget fits the page when the viewport narrows and widens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.focus('#room-name-input');
  await waitForTurnstile(page);
  for (const width of [320, 1024, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const box = await page.locator('#turnstile-widget').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
});

test('the card fan is one labelled image of the six values and shows on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/');
  const fan = page.getByRole('img', { name: 'Fibonacci planning poker cards: 1, 2, 3, 5, 8, 13' });
  await expect(fan).toBeVisible();
  await expect(fan.locator('.lp-card__value')).toHaveText(['1', '2', '3', '5', '8', '13']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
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

test('host of two rooms reopens the first in a fresh tab and is Facilitator', async ({ context }) => {
  const first = await context.newPage();
  const { inviteUrl } = await createRoom(first, { room: 'Room A' });
  await expectFacilitator(first);
  await first.close();
  const second = await context.newPage();
  await createRoom(second, { room: 'Room B' });
  await expectFacilitator(second);

  const reopened = await context.newPage();
  await reopened.goto(inviteUrl);
  await reopened.fill('#join-name-input', 'Host');
  await reopened.click('#join-button');
  await expect(reopened.locator('#room-display')).toContainText('Room A');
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
  const hostKey = await page.evaluate(() => JSON.parse(localStorage.getItem('scrumPokerHost')).at(-1).hostKey);
  expect(hostKey).toMatch(/^[0-9a-f]{32}$/);
  expect(page.url()).not.toContain(hostKey);
  expect(page.url()).toMatch(/\/join\?token=[0-9a-f]{32}$/);

  await expect.poll(() => loginFrames.length).toBeGreaterThan(0);
  expect(loginFrames[0].payload.hostKey).toBe(hostKey);
  expect(socketUrls.length).toBeGreaterThan(0);
  for (const url of socketUrls) expect(url).not.toContain(hostKey);
});

const STORAGE_NOTICE = "Your browser blocked saving this room's host key. If you leave or refresh, you may need another facilitator to restore your Facilitator role.";
const VERIFY_UNAVAILABLE = "Verification couldn't load. Check any content blocker for challenges.cloudflare.com, then reload.";

function blockStorage(page, name) {
  return page.addInitScript((storageName) => {
    Object.defineProperty(window, storageName, {
      configurable: true,
      get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    });
  }, name);
}

async function fillSplash(page) {
  await page.goto('/');
  await page.fill('#room-name-input', 'Sprint 42');
  await page.fill('#host-name-input', 'Host');
  await waitForTurnstile(page);
}

function countRoomPosts(page) {
  const posts = [];
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/api/rooms')) posts.push(req); });
  return posts;
}

async function joinByName(page) {
  await expect(page.locator('#join-name-input')).toBeVisible();
  await page.fill('#join-name-input', 'Host');
  await page.click('#join-button');
  await expect(page.locator('#poker-room-section')).toBeVisible();
}

test('localStorage blocked: the notice shows before any room is created, Continue seats the Facilitator', async ({ page }) => {
  await blockStorage(page, 'localStorage');
  const posts = countRoomPosts(page);
  await fillSplash(page);
  await page.click('#create-room-button');
  await expect(page.locator('#storage-notice')).toBeVisible();
  await expect(page.locator('#storage-notice-text')).toHaveText(STORAGE_NOTICE);
  expect(posts).toHaveLength(0);
  await page.click('#storage-continue-button');
  await page.waitForURL(/\/join\?token=[0-9a-f]{32}$/);
  await expect(page.locator('#poker-room-section')).toBeVisible();
  expect(posts).toHaveLength(1);
  await expectFacilitator(page);
});

test('sessionStorage blocked: no notice; the join page asks for a name and the hostKey seats the Facilitator', async ({ page }) => {
  await blockStorage(page, 'sessionStorage');
  const loginKeys = [];
  page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => {
    const frame = JSON.parse(payload);
    if (frame.type === 'login') loginKeys.push(frame.payload.hostKey);
  }));
  await fillSplash(page);
  await page.click('#create-room-button');
  await page.waitForURL(/\/join\?token=[0-9a-f]{32}$/);
  await joinByName(page);
  await expectFacilitator(page);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('scrumPokerHost')).at(-1).hostKey);
  expect(loginKeys[0]).toBe(stored);
});

test('both storages blocked: notice, Continue, name prompt, Facilitator', async ({ page }) => {
  await blockStorage(page, 'localStorage');
  await blockStorage(page, 'sessionStorage');
  await fillSplash(page);
  await page.click('#create-room-button');
  await expect(page.locator('#storage-notice')).toBeVisible();
  await expect(page.locator('#storage-notice-text')).toHaveText(STORAGE_NOTICE);
  await page.click('#storage-continue-button');
  await page.waitForURL(/\/join\?token=[0-9a-f]{32}$/);
  await joinByName(page);
  await expectFacilitator(page);
});

test('probe passes but the host-key write fails: notice after creation, Continue enters the room', async ({ page }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function guarded(key, value) {
      if (key === 'scrumPokerHost') throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  const posts = countRoomPosts(page);
  await fillSplash(page);
  await page.click('#create-room-button');
  await expect(page.locator('#storage-notice')).toBeVisible();
  await expect(page.locator('#storage-notice-text')).toHaveText(STORAGE_NOTICE);
  expect(posts).toHaveLength(1);
  expect(new URL(page.url()).pathname).toBe('/');
  await page.click('#storage-continue-button');
  await page.waitForURL(/\/join\?token=[0-9a-f]{32}$/);
  await expect(page.locator('#poker-room-section')).toBeVisible();
  await expectFacilitator(page);
});

test('Turnstile loads on the first interaction with the form, not on page load', async ({ page }) => {
  const requests = [];
  page.on('request', (r) => { if (r.url().startsWith('https://challenges.cloudflare.com/')) requests.push(r.url()); });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  expect(requests).toEqual([]);
  await page.focus('#room-name-input');
  await waitForTurnstile(page);
  expect(requests.length).toBeGreaterThan(0);
});

async function expectVerifyUnavailable(page) {
  await expect(page.locator('#verify-unavailable')).toBeVisible();
  await expect(page.locator('#verify-unavailable-text')).toHaveText(VERIFY_UNAVAILABLE);
  await expect(page.locator('#verify-reload-button')).toBeVisible();
  await expect(page.locator('#create-room-button')).toBeDisabled();
}

test('Turnstile script blocked: verification message, Reload, Create disabled', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', (route) => route.abort());
  await page.goto('/');
  await page.focus('#room-name-input');
  await expectVerifyUnavailable(page);
});

test('Turnstile widget error: verification message, Reload, Create disabled', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: "window.turnstile = { render(el, o) { setTimeout(() => o['error-callback']('110200'), 0); return 'w'; }, reset() {} };",
  }));
  await page.goto('/');
  await page.focus('#room-name-input');
  await expectVerifyUnavailable(page);
});

test('Turnstile script loads but never defines turnstile: verification message, Create disabled', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: '/* noop */',
  }));
  await page.goto('/');
  await page.focus('#room-name-input');
  await expectVerifyUnavailable(page);
});

test('Turnstile script hangs: verification message after the load timeout, Create disabled', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', () => {});
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.focus('#room-name-input');
  await expect(page.locator('#verify-unavailable')).toBeVisible({ timeout: 15000 });
  await expectVerifyUnavailable(page);
});

test('/api/config fails: verification message, Create disabled', async ({ page }) => {
  await page.route('**/api/config', (route) => route.fulfill({
    status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>',
  }));
  await page.goto('/');
  await page.focus('#room-name-input');
  await expectVerifyUnavailable(page);
  await expect(page.locator('#create-error')).toBeHidden();
});

test('the splash shows the planning poker how-to and every description names Scrum and Agile teams', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 2, name: 'How to run planning poker' })).toBeVisible();
  const description = await page.locator('meta[name="description"]').getAttribute('content');
  expect(description).toContain('for Scrum and Agile teams.');
  for (const selector of ['meta[property="og:description"]', 'meta[name="twitter:description"]']) {
    expect(await page.locator(selector).getAttribute('content')).toBe(description);
  }
  const graph = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
  const nodes = graph['@graph'] ?? [graph];
  const app = nodes.find((node) => node['@type'] === 'WebApplication');
  expect(app.description).toBe(description);
});
