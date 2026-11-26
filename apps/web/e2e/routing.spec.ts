import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('restores the patient, date, and tab across direct loads and browser history', async ({ page, context }) => {
  const clinic = await page.request.put('/api/clinic-settings', {
    data: { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '18:00' } },
  });
  expect(clinic.ok()).toBe(true);
  async function createPatient(name: string) {
    const response = await page.request.post('/api/patients', {
      data: { name, medicationWindow: null, idempotencyKey: randomUUID() },
    });
    expect(response.status()).toBe(201);
    const { id } = await response.json();
    return '/patients/' + id;
  }
  const first = await createPatient('Routing First Example');
  const second = await createPatient('Routing Second Example');
  await page.clock.setFixedTime(new Date('2026-11-25T02:00:00Z'));

  const date = page.getByLabel('Patient day', { exact: true });
  async function expectPatient(path: string, name: string, day: string, tab: string) {
    await expect(page).toHaveURL(path + '/' + tab.toLowerCase() + '?date=' + day);
    await expect(page.getByRole('heading', { name })).toBeVisible();
    await expect(date).toHaveValue(day);
    await expect(page.getByRole('tab', { name: tab, selected: true })).toBeVisible();
  }

  await page.goto('/');
  await expect(page).toHaveURL('/patients');
  await page.getByRole('link', { name: 'Routing First Example' }).click();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Schedule');
  await page.getByRole('tab', { name: 'Meetings' }).click();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Meetings');
  await date.fill('2024-02-29');
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Meetings');
  await page.clock.setFixedTime(new Date('2026-11-26T02:00:00Z'));
  const sharedUrl = page.url();
  await page.reload();
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Meetings');

  const newTab = await context.newPage();
  await newTab.goto(sharedUrl);
  await expect(newTab.getByRole('heading', { name: 'Routing First Example' })).toBeVisible();
  await expect(newTab.getByLabel('Patient day', { exact: true })).toHaveValue('2024-02-29');
  await expect(newTab.getByRole('tab', { name: 'Meetings', selected: true })).toBeVisible();
  await newTab.close();

  await page.getByRole('link', { name: 'Routing Second Example' }).click();
  await expectPatient(second, 'Routing Second Example', '2026-11-25', 'Schedule');
  await page.goBack();
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Meetings');
  await page.goBack();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Meetings');
  await page.goBack();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Schedule');
  await page.goBack();
  await expect(page).toHaveURL('/patients');
  await page.goForward();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Schedule');
  await page.goForward();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Meetings');
  await page.goForward();
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Meetings');
  await page.goForward();
  await expectPatient(second, 'Routing Second Example', '2026-11-25', 'Schedule');

  const dayRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/') && (request.url().includes('/days/') || request.method() !== 'GET')) {
      dayRequests.push(request.url());
    }
  });
  for (const [path, message] of [
    ['/patients/' + randomUUID() + '/schedule?date=2024-02-29', 'Patient not found.'],
    [first + '/schedule?date=2025-02-29', 'Invalid patient day.'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(page).toHaveURL(path);
    await page.getByRole('link', { name: 'Back to patients' }).click();
    await expect(page).toHaveURL('/patients');
  }
  expect(dayRequests).toEqual([]);
});
