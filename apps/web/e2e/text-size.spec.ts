import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openBusyToday } from './today-fixtures';

for (const hasTouch of [true, false]) {
  test.describe(hasTouch ? 'touch' : 'mouse', () => {
    test.use({ hasTouch, isMobile: hasTouch, viewport: { width: 960, height: 390 } });

    test('uses role defaults at boot and on direct settings loads without saving them', async ({ page }) => {
      await page.goto('/settings');
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
      const root = page.locator('html');
      await expect(root).toHaveCSS('font-size', '16px');
      await expect(await page.request.post('/api/auth/login', { data: { username: 'test.case.manager', password: 'test' } })).toBeOK();
      const patient = await page.request.post('/api/patients', {
        data: { password: 'test', name: 'Text defaults ' + randomUUID(), medicationWindow: null, idempotencyKey: randomUUID() },
      });
      const { username } = await patient.json();
      for (const [account, size, pixels] of [['test.case.manager', 'Small', '16px'], [username, 'Medium', '18px']] as const) {
        await expect(await page.request.post('/api/auth/login', { data: { username: account, password: 'test' } })).toBeOK();
        await page.reload();
        await expect(page.getByRole('radio', { name: size, exact: true })).toBeChecked();
        await expect(root).toHaveCSS('font-size', pixels);
        expect(await page.evaluate(() => localStorage.getItem('medspread:text-size'))).toBeNull();
      }
    });
  });
}

test('text size updates immediately and stays on the device across reloads and accounts', async ({ page }) => {
  async function signIn(username: string) {
    await expect(await page.request.post('/api/auth/login', { data: { username, password: 'test' } })).toBeOK();
  }

  await signIn('test.case.manager');
  const patient = await page.request.post('/api/patients', {
    data: { password: 'test', name: 'Text Size Example', medicationWindow: null, idempotencyKey: randomUUID() },
  });
  expect(patient.status()).toBe(201);
  const { username } = await patient.json();

  await page.goto('/settings');
  const size = page.getByRole('group', { name: 'Text size', exact: true });
  const small = size.getByRole('radio', { name: 'Small', exact: true });
  const medium = size.getByRole('radio', { name: 'Medium', exact: true });
  const large = size.getByRole('radio', { name: 'Large', exact: true });
  const root = page.locator('html');
  const header = page.getByRole('banner');
  const navigation = header.getByRole('navigation', { name: 'Main navigation' });
  const brand = header.getByRole('link', { name: 'medspread' });
  const accountName = header.getByText('Test Case Manager', { exact: true });
  const signOut = header.getByRole('button', { name: 'Sign out' });
  const centerY = (element: Element) => {
    const { top, height } = element.getBoundingClientRect();
    return top + height / 2;
  };
  async function expectStaffHeader(width: number, inline: boolean) {
    await page.setViewportSize({ width, height: 650 });
    const links = navigation.getByRole('link');
    await expect(links).toHaveCount(6);
    const tabTops = await links.evaluateAll((elements) => elements.map((link) => link.getBoundingClientRect().top));
    expect(Math.max(...tabTops) - Math.min(...tabTops)).toBeLessThanOrEqual(1);
    const accountCenter = await signOut.evaluate(centerY);
    expect(Math.abs(await accountName.evaluate(centerY) - accountCenter)).toBeLessThanOrEqual(1);
    expect(Math.abs(await brand.evaluate(centerY) - accountCenter)).toBeLessThanOrEqual(1);
    if (inline) {
      expect(Math.abs(await navigation.evaluate(centerY) - accountCenter)).toBeLessThanOrEqual(1);
    } else {
      expect(tabTops[0]).toBeGreaterThanOrEqual(await signOut.evaluate((element) => element.getBoundingClientRect().bottom));
    }
    expect(await header.evaluate((element) => element.scrollWidth)).toBe(width);
  }
  await expect(small).toBeChecked();
  await expect(root).toHaveCSS('font-size', '16px');
  await expectStaffHeader(1440, true);
  await expect(header).toHaveCSS('height', '60px');
  await expect(navigation.getByRole('link').first()).toHaveAccessibleName('Today');
  await expectStaffHeader(847, false);
  await expectStaffHeader(848, true);
  await small.press('ArrowRight');
  await page.reload();
  await expect(medium).toBeChecked();
  await expect(root).toHaveCSS('font-size', '18px');
  await expectStaffHeader(953, false);
  await expectStaffHeader(954, true);
  await medium.press('ArrowLeft');
  await expect(small).toBeChecked();
  await expect(root).toHaveCSS('font-size', '16px');
  await large.check();
  await expect(root).toHaveCSS('font-size', '20px');

  await page.reload();
  await expect(large).toBeChecked();
  await expect(root).toHaveCSS('font-size', '20px');
  await expectStaffHeader(900, false);
  await expectStaffHeader(641, false);

  await page.setViewportSize({ width: 640, height: 550 });
  const mobile = page.getByRole('navigation', { name: 'Staff navigation' });
  await expect(mobile).toBeVisible();
  await expect(navigation).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 550 });
  await mobile.getByRole('link', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(root).toHaveCSS('font-size', '20px');

  await signIn(username);
  await page.goto('/settings');
  await expect(large).toBeChecked();
  await expect(root).toHaveCSS('font-size', '20px');
  expect(await root.evaluate((element) => element.scrollWidth)).toBe(320);
  await small.check();
  await page.getByRole('link', { name: 'My Day', exact: true }).click();
  const heading = page.getByRole('heading', { name: 'My Day', exact: true });
  await expect(heading).toHaveCSS('font-size', '30px');
  await page.reload();
  await expect(heading).toHaveCSS('font-size', '30px');
});

for (const size of ['small', 'large'] as const) {
  test('keeps the folded Today readable at ' + size + ' text', async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('medspread:text-size', value), size);
    for (const width of [412, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const { day, attention, upcoming } = await openBusyToday(page, { crowded: true });
      await expect(page.locator('html')).toHaveCSS('font-size', size === 'large' ? '20px' : '16px');
      await day.getByRole('button', { name: 'Show day chart' }).click();
      await attention.getByRole('button', { name: /^Show 3 more patients/ }).click();
      await expect(upcoming.getByRole('listitem')).toHaveCount(7);
      await expect(attention).toContainText('1 dose can’t fit');
      await page.screenshot({ path: testInfo.outputPath('today-' + size + '-text-' + width + '.png'), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      // Nothing in a row is squeezed or pushed past the card.
      const card = (await attention.boundingBox())!;
      for (const part of await attention.locator('.today-person > *').all()) {
        const box = (await part.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + .5);
      }
      for (const name of await attention.locator('.today-who').all()) expect((await name.boundingBox())!.width).toBeGreaterThan(120);
      for (const avatar of await attention.locator('.today-person > .today-avatar').all()) {
        expect((await avatar.boundingBox())!.width).toBe(34);
      }
    }
  });
}

test('keeps an explicit choice through logout and sign-in when storage is blocked', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Disabled', 'SecurityError'); } });
  });
  await page.goto('/settings');
  const login = page.getByRole('button', { name: 'Sign in', exact: true });
  await page.getByRole('combobox', { name: 'Account' }).selectOption({ label: '[Doctor] Test Doctor' });
  await login.click();
  const large = page.getByRole('radio', { name: 'Large', exact: true });
  await large.check();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(login).toBeVisible();
  await expect(page.locator('html')).toHaveCSS('font-size', '20px');
  await page.getByRole('combobox', { name: 'Account' }).selectOption({ label: '[Doctor] Test Doctor' });
  await login.click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Settings' }).click();
  await expect(large).toBeChecked();
});
