import { randomUUID } from 'node:crypto';
import { expect, test, type Request } from '@playwright/test';

test('restores the patient, date, and tab across direct loads and browser history', async ({ page, context }) => {
  const login = await page.request.post('/api/auth/login', { data: { username: 'test.doctor', password: 'test' } });
  expect(login.ok()).toBe(true);
  const clinic = await page.request.put('/api/clinic-settings', {
    data: { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '18:00' } },
  });
  expect(clinic.ok()).toBe(true);
  async function createPatient(name: string) {
    const response = await page.request.post('/api/patients', {
      data: { password: 'test', name, medicationWindow: null, idempotencyKey: randomUUID() },
    });
    expect(response.status()).toBe(201);
    const { id } = await response.json();
    return '/patients/' + id;
  }
  const first = await createPatient('Routing First Example');
  const secondName = 'Routing Second ' + 'Example'.repeat(12);
  const second = await createPatient(secondName);
  await page.clock.setFixedTime(new Date('2026-11-25T02:00:00Z'));

  const date = page.getByLabel('Patient day', { exact: true });
  const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
  const patients = page.getByRole('list', { name: 'Active patients', exact: true });
  const firstRow = patients.getByRole('link', { name: /^Routing First Example/ });
  const secondRow = patients.getByRole('link', { name: new RegExp('^' + secondName) });
  async function expectPatient(path: string, name: string, day: string, tab: string) {
    await expect(page).toHaveURL(path + '/' + (tab === 'Events' ? 'meetings' : tab.toLowerCase()) + '?date=' + day);
    await expect(page.getByRole('heading', { name })).toBeVisible();
    await expect(date).toHaveValue(day);
    await expect(page.getByRole('tab', { name: tab, selected: true })).toBeVisible();
    await expect(breadcrumb.getByRole('link', { name, exact: true })).toBeVisible();
    await expect(breadcrumb.getByText(tab, { exact: true })).toHaveAttribute('aria-current', 'page');
  }

  await page.goto('/');
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link')).toHaveText(['Today', 'Requests', 'Patients', 'Medications', 'Events', 'Settings']);
  const today = nav.getByRole('link', { name: 'Today', exact: true });
  await expect(today).toHaveAttribute('href', '/');
  await expect(today).toHaveAttribute('aria-current', 'page');
  const attention = page.getByRole('region', { name: 'Needs attention' });
  await attention.getByRole('link', { name: 'Routing First Example', exact: true }).click();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Schedule');
  const home = page.getByRole('link', { name: 'medspread' });
  await home.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await nav.getByRole('link', { name: 'Patients' }).click();
  await firstRow.click();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Schedule');
  await page.getByRole('tab', { name: 'Events' }).click();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Events');
  await date.fill('2024-02-29');
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Events');
  await page.clock.setFixedTime(new Date('2026-11-26T02:00:00Z'));
  const sharedUrl = page.url();
  await page.reload();
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Events');

  const newTab = await context.newPage();
  await newTab.goto(sharedUrl);
  await expect(newTab.getByRole('heading', { name: 'Routing First Example' })).toBeVisible();
  await expect(newTab.getByLabel('Patient day', { exact: true })).toHaveValue('2024-02-29');
  await expect(newTab.getByRole('tab', { name: 'Events', selected: true })).toBeVisible();
  await newTab.getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Routing First Example', exact: true }).press('Enter');
  await expect(newTab).toHaveURL(first + '/schedule?date=2024-02-29');
  await expect(newTab.getByRole('tab', { name: 'Schedule', selected: true })).toBeVisible();
  await newTab.close();

  await breadcrumb.getByRole('link', { name: 'Patients', exact: true }).click();
  await expect(page).toHaveURL('/patients');
  await expect(firstRow).toBeFocused();
  await secondRow.click();
  await expectPatient(second, secondName, '2026-11-25', 'Schedule');
  await page.goBack();
  await expect(page).toHaveURL('/patients');
  await expect(secondRow).toBeFocused();
  await page.goBack();
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Events');
  await page.goBack();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Events');
  await page.goBack();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Schedule');
  await page.goBack();
  await expect(page).toHaveURL('/patients');
  await page.goForward();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Schedule');
  await page.goForward();
  await expectPatient(first, 'Routing First Example', '2026-11-24', 'Events');
  await page.goForward();
  await expectPatient(first, 'Routing First Example', '2024-02-29', 'Events');
  await page.goForward();
  await expect(page).toHaveURL('/patients');
  await page.goForward();
  await expectPatient(second, secondName, '2026-11-25', 'Schedule');
  await expect(page.getByText('No plan exists for this date.')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  const dayRequests: string[] = [];
  const captureInvalidRoute = (request: Request) => {
    if (request.url().includes('/api/') && (request.url().includes('/days/') || request.method() !== 'GET')) {
      dayRequests.push(request.url());
    }
  };
  page.on('request', captureInvalidRoute);
  for (const [path, message] of [
    ['/patients/' + randomUUID() + '/schedule?date=2024-02-29', 'Patient not found.'],
    [first + '/schedule?date=2025-02-29', 'Invalid patient day.'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(page).toHaveURL(path);
    await expect(page.getByRole('list', { name: 'Active patients' })).toHaveCount(0);
    await expect(date).toHaveCount(0);
  }
  expect(dayRequests).toEqual([]);
  page.off('request', captureInvalidRoute);
  await page.getByRole('link', { name: 'Back to patients' }).click();
  await expect(page).toHaveURL('/patients');
  await expect(firstRow.getByText('No schedule yet')).toBeVisible();

  const search = page.getByRole('searchbox', { name: 'Find a patient' });
  await search.fill('routing second');
  await expect(firstRow).toBeHidden();
  await page.setViewportSize({ width: 390, height: 400 });
  await secondRow.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 40));
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  // A programmatic click keeps the position: Playwright would scroll the row into view first.
  await secondRow.evaluate((row: HTMLElement) => row.click());
  await expect(page.getByRole('heading', { name: secondName })).toBeFocused();
  await page.goBack();
  await expect(search).toHaveValue('routing second');
  await expect(secondRow).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrolled);
});
