const { test, expect } = require('@playwright/test');
const WebSocket = require('ws');
const { createRoom, hostInNewContext } = require('./helpers/createRoom');

const WS_URL = 'ws://127.0.0.1:3066/ws';

// Routes the page's sockets through to the real server, keeping a handle on each.
async function trackSockets(page) {
  const sockets = [];
  await page.routeWebSocket(/\/ws/, (ws) => {
    sockets.push({ ws, at: performance.now() });
    ws.connectToServer();
  });
  return sockets;
}

function openSocket(token) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${WS_URL}?token=${token}`);
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', () => resolve(null));
    ws.once('error', () => resolve(null));
  });
}

// Opens sockets from this IP until the server refuses one, whatever is already open.
async function fillSlots(token, into) {
  for (let i = 0; i < 45; i += 1) {
    const ws = await openSocket(token);
    if (!ws) return;
    into.push(ws);
  }
  throw new Error('the per-IP cap never refused a socket');
}

test('a rate-limit close tells the host why, and a manual Join restores Facilitator', async ({ page }) => {
  const sockets = await trackSockets(page);
  await createRoom(page, { room: 'rc-host-1008', name: 'Alice' });

  await sockets[0].ws.close({ code: 1008, reason: 'Too many messages' });
  await expect(page.locator('#join-error')).toContainText('too many messages');
  await page.fill('#join-name-input', 'Alice');

  await page.click('#join-button');
  await expect(page.locator('#poker-room-section')).toBeVisible();
  await expect(page.locator('#facilitator-controls')).toBeVisible();
  expect(sockets).toHaveLength(2);
});

test('a host refused while the server is busy keeps retrying, then recovers', async ({ page }) => {
  test.setTimeout(60_000);
  const sockets = await trackSockets(page);
  const { shareToken } = await createRoom(page, { room: 'rc-host-busy', name: 'Alice' });

  const others = [];
  try {
    await fillSlots(shareToken, others);
    await sockets[0].ws.close({ code: 1001 });
    await expect(page.locator('#connection-status')).toHaveText('Reconnecting...');
    await expect(page.locator('#connection-status')).toHaveClass('disconnected');
    await fillSlots(shareToken, others);
  } finally {
    others.forEach((ws) => ws.close());
  }

  await expect(page.locator('#connection-status')).toHaveText('Connected', { timeout: 30_000 });
  await expect(page.locator('#facilitator-controls')).toBeVisible();
  expect(sockets.length).toBeGreaterThanOrEqual(2);
});

test('a guest who drops reconnects, and one who joins after the room closed is told the room may be gone or the server busy', async ({ page, browser }) => {
  const { inviteUrl } = await createRoom(page, { room: 'rejoin-refused', name: 'Alice' });

  const anonCtx = await browser.newContext();
  const anon = await anonCtx.newPage();
  try {
    const guestSockets = await trackSockets(anon);
    await anon.goto(inviteUrl);
    await anon.fill('#join-name-input', 'Guest');
    await anon.click('#join-button');
    await expect(anon.locator('#poker-room-section')).toBeVisible();

    await guestSockets[0].ws.close({ code: 1001 });
    await expect(anon.locator('#connection-status')).toHaveText('Reconnecting...');
    await expect(anon.locator('#poker-room-section')).toBeVisible();
    await expect(anon.locator('#connection-status')).toHaveText('Connected');

    await page.click('#end-session-button');
    await page.click('#confirm-end-session-button');
    await expect(page.locator('#join-section')).toBeVisible();

    await anon.goto(inviteUrl);
    await anon.fill('#join-name-input', 'Guest');
    await anon.click('#join-button');
    await expect(anon.locator('#join-error')).toContainText('may have closed, or the server is busy');
  } finally {
    await anonCtx.close();
  }
});

// Tracks a guest page's sockets and the frames it sends to the server.
async function trackGuestSockets(page) {
  const sockets = [];
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sent = [];
    const server = ws.connectToServer();
    ws.onMessage((message) => { sent.push(JSON.parse(message)); server.send(message); });
    sockets.push({ ws, sent });
  });
  return sockets;
}

async function joinGuestPage(browser, token) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const sockets = await trackGuestSockets(page);
  await page.goto(`/join?token=${token}`);
  await page.fill('#join-name-input', 'Guest');
  await page.click('#join-button');
  await expect(page.locator('#poker-room-section')).toBeVisible();
  return { context, page, sockets };
}

test('an active guest retry that gets a 1008 close stops and explains', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'rc-1008-retry' });
  const guest = await joinGuestPage(browser, member.shareToken);
  try {
    await guest.sockets[0].ws.close({ code: 1001 });
    await expect(guest.page.locator('#connection-status')).toHaveText('Reconnecting...');
    await expect.poll(() => guest.sockets.length).toBe(2);
    await guest.sockets[1].ws.close({ code: 1008, reason: 'Too many messages' });
    await expect(guest.page.locator('#join-error')).toContainText('too many messages');
    await guest.page.waitForTimeout(2500);
    expect(guest.sockets).toHaveLength(2);
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});

test('a manual Join after a 1008 close still sends the rejoin key', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'rc-key-kept' });
  const guest = await joinGuestPage(browser, member.shareToken);
  try {
    await expect.poll(() => guest.page.evaluate(() => sessionStorage.getItem('scrumPokerGuest'))).toContain('rejoinKey');
    const { rejoinKey } = JSON.parse(await guest.page.evaluate(() => sessionStorage.getItem('scrumPokerGuest')));
    expect(guest.sockets[0].sent[0].payload.rejoinKey).toBeUndefined();

    await guest.sockets[0].ws.close({ code: 1008, reason: 'Too many messages' });
    await expect(guest.page.locator('#join-error')).toContainText('too many messages');
    await guest.page.click('#join-button');
    await expect(guest.page.locator('#poker-room-section')).toBeVisible();
    expect(guest.sockets[1].sent[0].payload.rejoinKey).toBe(rejoinKey);
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});

test('a 4000 close without the replaced message is terminal and does not reconnect', async ({ browser }) => {
  const member = await hostInNewContext(browser, { room: 'rc-4000' });
  const guest = await joinGuestPage(browser, member.shareToken);
  try {
    await guest.sockets[0].ws.close({ code: 4000, reason: 'replaced' });
    await expect(guest.page.locator('#join-error')).toHaveText('This session continued in another tab or window.');
    await guest.page.waitForTimeout(2500);
    expect(guest.sockets).toHaveLength(1);
  } finally {
    await Promise.all([member.context.close(), guest.context.close()]);
  }
});

// Wraps the (routed) WebSocket so a test can wait until the page's close handler has run.
function countHandledCloses(page) {
  return page.evaluate(() => {
    const Routed = window.WebSocket;
    window.closesHandled = 0;
    window.WebSocket = class extends Routed {
      constructor(...args) {
        super(...args);
        this.addEventListener('close', () => setTimeout(() => { window.closesHandled += 1; }, 0));
      }
    };
  });
}

test('a closed-room refusal followed by the server close keeps the closed-room message', async ({ page }) => {
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage(() => {
      ws.send(JSON.stringify({ type: 'error', payload: { message: 'This room has closed or the link is invalid.' } }));
      ws.close({ code: 1000 });
    });
  });
  await page.goto(`/join?token=${'c'.repeat(32)}`);
  await countHandledCloses(page);
  await page.fill('#join-name-input', 'Guest');
  await page.click('#join-button');
  await expect.poll(() => page.evaluate(() => window.closesHandled)).toBe(1);
  await expect(page.locator('#join-error')).toHaveText('This room has closed or the link is invalid.');
});

test('an ordinary server error that mentions "invalid" keeps the guest in the room', async ({ page }) => {
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage(() => {
      ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid vote value.' } }));
    });
  });
  await page.goto(`/join?token=${'c'.repeat(32)}`);
  await page.fill('#join-name-input', 'Guest');
  await page.click('#join-button');
  await expect(page.locator('#vote-error')).toHaveText('Invalid vote value.');
  await expect(page.locator('#join-error')).not.toHaveText('Invalid vote value.');
});
