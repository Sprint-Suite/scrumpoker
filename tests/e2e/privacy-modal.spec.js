const { test, expect } = require('@playwright/test');

const BODY_LINE = 'Sprintpoker keeps nothing on the server beyond the room you are in';
const dialog = (page) => page.locator('dialog.privacy-modal');
const footerLink = (page) => page.locator('.lp-footer a[data-privacy-modal]');

test('footer Privacy opens over the splash and restores focus on Esc', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');

  await footerLink(page).click();
  await expect(dialog(page)).toHaveAttribute('open', '');
  await expect(page.locator('#privacy-modal-title')).toBeFocused();
  await expect(dialog(page)).toContainText(BODY_LINE);
  expect(new URL(page.url()).pathname).toBe('/');

  await page.keyboard.press('Escape');
  await expect(dialog(page)).not.toHaveAttribute('open', '');
  await expect(footerLink(page)).toBeFocused();
  expect(errors).toEqual([]);
});

test('Close button and a backdrop click both close it, and the text appears once', async ({ page }) => {
  await page.goto('/');
  await footerLink(page).click();
  await page.locator('.privacy-modal .licence-modal__close').click();
  await expect(dialog(page)).not.toHaveAttribute('open', '');

  await footerLink(page).click();
  await page.mouse.click(5, 5);
  await expect(dialog(page)).not.toHaveAttribute('open', '');

  await footerLink(page).click();
  await expect(page.getByText(BODY_LINE)).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(1);
});

test('if the privacy text cannot load, the link goes to the privacy page', async ({ page }) => {
  await page.goto('/');
  await page.route('**/privacy', (route) => (route.request().resourceType() === 'fetch' ? route.abort() : route.continue()));
  await footerLink(page).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.locator('h1')).toHaveText('Privacy');
});
