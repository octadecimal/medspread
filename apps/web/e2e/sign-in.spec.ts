import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('switches from named staff to a read-only patient session across tabs', async ({ page, context }) => {
  await page.goto('/');
  const picker = page.getByRole('combobox', { name: 'Account' });
  const signIn = page.getByRole('button', { name: 'Sign in' });
  const signOut = page.getByRole('button', { name: 'Sign out' });
  for (const title of ['Doctor', 'Nurse', 'Tech', 'Therapist', 'Kitchen', 'Case Manager']) {
    await expect(picker.getByRole('option', { name: `[${title}] Test ${title}` })).toHaveCount(1);
  }
  await picker.selectOption({ label: '[Doctor] Test Doctor' });
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await signIn.click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

  const response = await page.request.post('/api/patients', { data: {
    name: 'Example Patient', medicationWindow: null, idempotencyKey: randomUUID(),
  } });
  expect(response.status()).toBe(201);
  const { id, username } = await response.json();
  const secondTab = await context.newPage();
  await secondTab.goto('/patients/' + id);
  await expect(secondTab.getByText('Username ' + username, { exact: true })).toBeVisible();

  await signOut.click();
  await expect(secondTab.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await picker.selectOption({ label: '[Patient] Example Patient', value: username });
  await signIn.click();
  await expect(page.getByRole('heading', { name: 'My Day' })).toBeVisible();
  await expect(secondTab.getByRole('heading', { name: 'My Day' })).toBeVisible();
  await expect(secondTab).toHaveURL('/');
  await expect(secondTab.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  await expect(secondTab.getByText('Your schedule is not available yet.')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'My Day' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await signOut.click();
  await expect(picker.getByRole('option', { name: '[Doctor] Test Doctor' })).toHaveCount(1);
  await expect(secondTab.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
