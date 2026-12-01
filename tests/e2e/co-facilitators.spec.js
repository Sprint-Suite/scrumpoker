const { test, expect } = require('@playwright/test');
const { hostInNewContext, joinAsGuest } = require('./helpers/createRoom');

const row = (page, name) => page.locator('.participant-row').filter({ hasText: name });
const roleOptions = (page, name) => row(page, name).locator('.participant-role-select option');
const ownRole = (page) => page.locator('.participant-row').filter({ has: page.locator('.is-current-user') }).locator('.participant-role');

test('a facilitator adds a co-facilitator who keeps the room running after they leave', async ({ browser }) => {
  const alice = await hostInNewContext(browser, { room: 'co-facilitator-room', name: 'Alice' });
  const bob = await joinAsGuest(browser, alice.inviteUrl, 'Bob');
  const carol = await joinAsGuest(browser, alice.inviteUrl, 'Carol');
  try {
    // A guest cannot take the role themselves.
    await expect(bob.page.locator('.participant-role-select')).toHaveCount(0);

    await row(alice.page, 'Bob').locator('.participant-role-select').selectOption('Facilitator');
    await expect(ownRole(bob.page)).toHaveText('(Facilitator)');
    await expect(ownRole(alice.page)).toHaveText('(Facilitator)');
    await expect(bob.page.locator('#facilitator-controls')).toBeVisible();
    await expect(carol.page.locator('.participant-role', { hasText: '(Facilitator)' })).toHaveCount(2);

    // With two facilitators, the role is no longer offered to anyone else.
    await expect(roleOptions(alice.page, 'Carol')).toHaveText(['Voter', 'Observer']);

    await alice.context.close();
    await expect(row(bob.page, 'Alice')).toHaveCount(0);
    await expect(ownRole(bob.page)).toHaveText('(Facilitator)');

    await carol.page.locator('button.vote-card[data-value="5"]').click();
    await bob.page.click('#show-votes-button');
    await expect(carol.page.locator('#average-vote')).toHaveText('5.0');
  } finally {
    await Promise.all([alice, bob, carol].map(({ context }) => context.close().catch(() => {})));
  }
});

test('a refused role change shows the error by the list and resets the select', async ({ browser }) => {
  const alice = await hostInNewContext(browser, { room: 'co-facilitator-refusal', name: 'Alice' });
  const bob = await joinAsGuest(browser, alice.inviteUrl, 'Bob');
  const carol = await joinAsGuest(browser, alice.inviteUrl, 'Carol');
  try {
    await row(alice.page, 'Bob').locator('.participant-role-select').selectOption('Facilitator');
    await expect(ownRole(bob.page)).toHaveText('(Facilitator)');
    await expect(roleOptions(alice.page, 'Carol')).toHaveText(['Voter', 'Observer']);

    // A stale page still offers the role the server now refuses.
    const carolSelect = row(alice.page, 'Carol').locator('.participant-role-select');
    await carolSelect.evaluate((select) => {
      select.insertAdjacentHTML('beforeend', '<option value="Facilitator">Facilitator</option>');
    });
    await carolSelect.selectOption('Facilitator');

    await expect(alice.page.locator('#role-error')).toHaveText('A room can have at most two facilitators.');
    await expect(alice.page.locator('#vote-error')).toBeHidden();
    await expect(row(alice.page, 'Carol').locator('.participant-role-select')).toHaveValue('Voter');
  } finally {
    await Promise.all([alice, bob, carol].map(({ context }) => context.close()));
  }
});
