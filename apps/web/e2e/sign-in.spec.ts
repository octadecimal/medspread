import { randomUUID } from 'node:crypto';
import type { ClinicSettings, DayPlan, Patient } from '@medspread/contracts';
import { expect } from '@playwright/test';
import { test } from './patient-fixtures';

test('sign-in keeps the demo available and reflows at 1000px', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto('/');
  const tagline = page.getByText('Every dose, in its place.');
  await expect(tagline).toBeVisible();
  await expect(page.getByRole('button', { name: 'Login as Demo Staff', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Login as Demo Patient', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 999, height: 800 });
  await expect(tagline).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Account' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('html').evaluate((html) => html.dataset.textSize = 'large');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('saving clinic settings updates the header clock across navigation', async ({ page }) => {
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
  await page.goto('/settings');
  const timezone = page.getByLabel('IANA timezone');
  const previous = await timezone.inputValue();
  const next = previous === 'UTC' ? 'America/Phoenix' : 'UTC';
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  for (const zone of [next, previous]) {
    await timezone.fill(zone);
    await page.getByRole('button', { name: 'Save clinic settings' }).click();
    await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
    const clock = page.getByLabel(new RegExp(`Clinic time.*${zone}$`));
    await expect(clock).toBeVisible();
    await navigation.getByRole('link', { name: 'Today', exact: true }).click();
    await expect(clock).toBeVisible();
    await navigation.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(timezone).toHaveValue(zone);
  }
});

test('a timezone change is saved until staff have used a current plan', async ({ page, trackPatient }) => {
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
  const settings: ClinicSettings = await (await page.request.get('/api/clinic-settings')).json();
  const next = settings.timezone === 'UTC' ? 'America/Phoenix' : 'UTC';
  const patient: Patient = await (await page.request.post('/api/patients', {
    data: { idempotencyKey: randomUUID(), name: 'Example Timezone', password: 'test', medicationWindow: null },
  })).json();
  trackPatient(patient.id);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: settings.timezone }).format(new Date());
  const day = '/api/patients/' + patient.id + '/days/' + today;
  await expect(await page.request.post(day, { data: { idempotencyKey: randomUUID() } })).toBeOK();

  await page.goto('/settings');
  const timezone = page.getByLabel('IANA timezone');
  const save = async (zone: string) => {
    await timezone.fill(zone);
    await page.getByRole('button', { name: 'Save clinic settings' }).click();
  };
  for (const zone of [next, settings.timezone]) {
    await save(zone);
    await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
    await expect(timezone).toHaveValue(zone);
  }

  const { version }: DayPlan = await (await page.request.get(day)).json();
  await expect(await page.request.put(day, {
    data: {
      idempotencyKey: randomUUID(), expectedVersion: version, kind: 'window', scope: 'today',
      value: { start: '09:00', end: '19:00' },
    },
  })).toBeOK();
  await save(next);
  await expect(page.getByRole('alert')).toContainText('1 patient has a plan that staff have used.');
  await expect(timezone).toHaveValue(next);
});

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

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Patients', exact: true }).click();
  await page.getByRole('button', { name: 'Add patient' }).click();
  await page.getByLabel('Patient name').fill('Example Patient');
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue('examplep');
  await page.getByLabel('Password', { exact: true }).fill('example-secret');
  const saving = page.waitForResponse((response) => response.url().endsWith('/api/patients') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save patient' }).click();
  const response = await saving;
  expect(response.status()).toBe(201);
  const { id, username } = await response.json();
  expect(username).toBe('examplep');
  const secondTab = await context.newPage();
  await secondTab.goto('/patients/' + id);
  await expect(secondTab.getByText('Username ' + username, { exact: true })).toBeVisible();

  await signOut.click();
  await expect(secondTab.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(secondTab).toHaveURL('/');
  await picker.selectOption({ label: '[Patient] Example Patient (examplep)', value: username });
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('wrong');
  await signIn.click();
  await expect(page.getByRole('alert')).toHaveText('Invalid credentials.');
  await password.fill('example-secret');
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
  await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL('/settings');
  await signOut.click();
  await expect(page).toHaveURL('/');
  await expect(picker.getByRole('option', { name: '[Doctor] Test Doctor' })).toHaveCount(1);
  await expect(secondTab.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await picker.selectOption({ label: '[Doctor] Test Doctor' });
  await signIn.click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page).toHaveURL('/');
});
