import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

async function checkAccessibility(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.map(({ id, nodes }) => ({
    id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  }))).toEqual([]);
}

// Native select heights and line breaks depend on the OS. Check vertical
// placement separately in that form and snapshot its column geometry.
async function checkVisuals(page: Page, name: string, regions: Record<string, Locator>, columnsOnly = false) {
  await page.evaluate(async () => { await document.fonts.ready; });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
  const lines = [columnsOnly ? 'x width (px)' : 'x y width height (px)'];
  for (const [label, region] of Object.entries(regions)) {
    await expect(region).toBeInViewport({ ratio: 1 });
    const appearance = await region.evaluate((element, columnsOnly) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const box = (columnsOnly ? [x, width] : [x, y, width, height]).map(Math.round).join(' ');
      return `${box} | ${style.fontSize} | ${style.color} on ${style.backgroundColor} | radius ${style.borderRadius}`;
    }, columnsOnly);
    lines.push(`${label}: ${appearance}`);
  }
  expect(lines.join('\n') + '\n').toMatchSnapshot(name + '.txt');
}

for (const [device, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(device, () => {
    const phone = device === 'phone';
    test.use({ viewport, hasTouch: phone, isMobile: phone });

    test('sign-in accessibility and appearance', async ({ page }) => {
      await page.goto('/');
      const account = page.getByRole('combobox', { name: 'Account' });
      await account.selectOption('test.doctor');
      const submit = page.getByRole('button', { name: 'Sign in' });
      await expect(submit).toBeEnabled();
      await checkAccessibility(page);
      const staff = page.getByRole('button', { name: 'Login as Demo Staff' });
      const patient = page.getByRole('button', { name: 'Login as Demo Patient' });
      await checkVisuals(page, 'sign-in-' + device, {
        heading: page.getByRole('heading', { name: 'Sign in' }),
        account, staff, patient,
      }, true);
      const input = (await account.boundingBox())!;
      const button = (await submit.boundingBox())!;
      const first = (await staff.boundingBox())!;
      const second = (await patient.boundingBox())!;
      expect(button.y).toBeGreaterThan(input.y + input.height);
      expect(first.y).toBeGreaterThan(button.y + button.height);
      if (phone) expect(second.y).toBeGreaterThan(first.y + first.height);
      else expect(second.y).toBe(first.y);
    });

    test('staff More accessibility and appearance', async ({ page }) => {
      await expect(await page.request.post('/api/auth/login', {
        data: { username: 'test.doctor', password: 'test' },
      })).toBeOK();
      await page.goto('/staff/more');
      const main = page.getByRole('main');
      const heading = main.getByRole('heading', { name: 'More' });
      await expect(heading).toBeVisible();
      await checkAccessibility(page);
      await checkVisuals(page, 'staff-more-' + device, {
        heading,
        medications: main.getByRole('link', { name: 'Medications' }),
        events: main.getByRole('link', { name: 'Events' }),
        settings: main.getByRole('link', { name: 'Settings' }),
        ...(phone ? { navigation: page.getByRole('navigation', { name: 'Staff navigation' }) } : {}),
      });
    });
  });
}
