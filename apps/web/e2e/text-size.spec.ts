import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('text size updates immediately and stays on the device across reloads and accounts', async ({ page }) => {
  async function signIn(username: string) {
    await expect(await page.request.post('/api/auth/login', { data: { username, password: 'test' } })).toBeOK();
  }

  await signIn('test.doctor');
  const patient = await page.request.post('/api/patients', {
    data: { name: 'Text Size Example', medicationWindow: null, idempotencyKey: randomUUID() },
  });
  expect(patient.status()).toBe(201);
  const { username } = await patient.json();

  await page.goto('/settings');
  const size = page.getByRole('group', { name: 'Text size', exact: true });
  const small = size.getByRole('radio', { name: 'Small', exact: true });
  const medium = size.getByRole('radio', { name: 'Medium', exact: true });
  const large = size.getByRole('radio', { name: 'Large', exact: true });
  const root = page.locator('html');
  await expect(medium).toBeChecked();
  await expect(root).toHaveCSS('font-size', '18px');
  await medium.press('ArrowLeft');
  await expect(small).toBeChecked();
  await expect(root).toHaveCSS('font-size', '16px');
  await large.check();
  await expect(root).toHaveCSS('font-size', '20px');

  await page.reload();
  await expect(large).toBeChecked();
  await expect(root).toHaveCSS('font-size', '20px');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(root).toHaveCSS('font-size', '20px');

  await signIn(username);
  await page.setViewportSize({ width: 320, height: 550 });
  await page.goto('/settings');
  await expect(large).toBeChecked();
  await expect(root).toHaveCSS('font-size', '20px');
  expect(await root.evaluate((element) => element.scrollWidth)).toBe(320);
  await small.check();
  await page.getByRole('link', { name: 'My Day', exact: true }).click();
  const heading = page.getByRole('heading', { name: 'My Day', exact: true });
  await expect(heading).toHaveCSS('font-size', '23px');
  await page.reload();
  await expect(heading).toHaveCSS('font-size', '23px');
});
