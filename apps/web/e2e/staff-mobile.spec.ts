import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('staff navigation groups workflow routes and keeps the More account reachable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.case.manager', password: 'test' },
  })).toBeOK();
  const patientName = 'Mobile Staff Example ' + 'UnbrokenName'.repeat(8);
  const patient = await page.request.post('/api/patients', {
    data: { name: patientName, password: 'test', medicationWindow: null, idempotencyKey: randomUUID() },
  });
  expect(patient.status()).toBe(201);

  await page.goto('/settings');
  await page.getByRole('radio', { name: 'Large', exact: true }).check();
  const nav = page.getByRole('navigation', { name: 'Staff navigation' });
  const today = nav.getByRole('link', { name: 'Today' });
  const requests = nav.getByRole('link', { name: 'Requests' });
  const patients = nav.getByRole('link', { name: 'Patients' });
  const more = nav.getByRole('link', { name: 'More' });
  const current = nav.locator('[aria-current="page"]');
  await expect(nav).toHaveCSS('position', 'fixed', { timeout: 5_000 });
  await expect(nav.getByRole('link')).toHaveText(['Today', 'Requests', 'Patients', 'More']);
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  await expect(page.getByRole('banner').getByText('Staff', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  for (const link of [today, requests, patients, more]) {
    await expect(link.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    const bounds = (await link.boundingBox())!;
    expect(bounds.width).toBeGreaterThanOrEqual(44);
    expect(bounds.height).toBeGreaterThanOrEqual(44);
  }
  const expectNoOverflow = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expect(current).toHaveText('More');
  await page.getByRole('link', { name: 'Staff directory' }).click();
  await expect(page).toHaveURL('/settings/staff');
  await expect(current).toHaveText('More');

  await today.click();
  await expect(current).toHaveText('Today');
  const heading = page.getByRole('heading', { name: 'Today', exact: true });
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  const rounds = page.getByRole('link', { name: 'Medication rounds' });
  const groups = page.getByRole('link', { name: 'Groups', exact: true });
  const handoff = page.getByRole('link', { name: 'Shift handoff' });
  await expect(rounds).toHaveAttribute('href', /^\/staff\/rounds\?date=\d{4}-\d{2}-\d{2}$/);
  await expect(groups).toHaveAttribute('href', /^\/staff\/groups\?date=\d{4}-\d{2}-\d{2}$/);
  const attention = page.getByRole('region', { name: 'Needs attention' });
  await expect(attention.getByRole('link', { name: patientName, exact: true })).toBeVisible();
  await expect(attention.getByRole('link', { name: 'Open schedule for ' + patientName })).toBeVisible();
  const headingBox = (await heading.boundingBox())!;
  const refreshBox = (await refresh.boundingBox())!;
  const roundsBox = (await rounds.boundingBox())!;
  const groupsBox = (await groups.boundingBox())!;
  const handoffBox = (await handoff.boundingBox())!;
  expect(refreshBox.x).toBeGreaterThan(headingBox.x);
  expect(refreshBox.y).toBeLessThan(headingBox.y + headingBox.height);
  expect(groupsBox.y).toBeGreaterThan(roundsBox.y + roundsBox.height);
  expect(Math.abs(handoffBox.y - groupsBox.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(roundsBox.width - (handoffBox.x + handoffBox.width - groupsBox.x))).toBeLessThanOrEqual(1);
  await expectNoOverflow();
  await refresh.focus();
  for (const link of [rounds, groups, handoff]) {
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
  }
  const patientSchedule = page.getByRole('main').getByRole('link', { name: patientName, exact: true });
  const groupsLoaded = page.locator('.groups-session summary').or(page.getByText('No scheduled groups on this date.')).first();
  const worklists = [
    { path: await rounds.getAttribute('href'), loaded: patientSchedule },
    { path: await groups.getAttribute('href'), loaded: groupsLoaded },
    { path: '/staff/handoff', loaded: patientSchedule },
  ];
  await page.getByRole('link', { name: 'View all requests' }).focus();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await requests.click();
  await expect(page.getByRole('main')).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  for (const { path, loaded } of worklists) {
    await page.goto(path!);
    await expect(current).toHaveText('Today');
    await expect(loaded).toBeVisible();
    await expectNoOverflow();
  }

  await requests.click();
  await page.getByRole('tab', { name: 'Meal replacements' }).click();
  await expect(page).toHaveURL('/staff/requests?tab=meals');
  await expect(current).toHaveText('Requests');
  await expectNoOverflow();
  await patients.click();
  const patientRow = page.getByRole('link', { name: patientName, exact: true });
  await patientRow.click();
  await expect(current).toHaveText('Patients');
  await expect(page.getByRole('heading', { name: patientName })).toBeFocused();
  await expectNoOverflow();
  const date = page.getByLabel('Patient day', { exact: true });
  await expect(date).toHaveValue(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
  const tabs = page.getByRole('tablist', { name: 'Patient day sections' });
  await tabs.getByRole('tab', { name: 'Schedule' }).press('End');
  await expect(tabs.getByRole('tab', { name: 'Activity', selected: true })).toBeFocused();
  await expect(date).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'Activity' }).press('Home');
  await expect(tabs.getByRole('tab', { name: 'Schedule', selected: true })).toBeFocused();
  await expect(date).toBeVisible();
  await expectNoOverflow();
  await patients.click();
  await expect(patientRow).toBeFocused();

  await more.click();
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  for (const [label, path] of [['Medications', '/medications'], ['Events', '/meetings'], ['Settings', '/settings']] as const) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(path);
    await expect(current).toHaveText('More');
    await more.click();
  }
  const account = page.getByRole('region', { name: 'Staff account' });
  await expect(account.getByText('Test Case Manager', { exact: true })).toBeVisible();
  const signOut = account.getByRole('button', { name: 'Sign out' });
  await page.getByRole('link', { name: 'Settings', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(signOut).toBeFocused();
  await expect.poll(async () => {
    const button = (await signOut.boundingBox())!;
    return button.y + button.height <= (await nav.boundingBox())!.y;
  }).toBe(true);
  await expectNoOverflow();
  await signOut.click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(nav).toHaveCount(0);
});

test.describe('wide coarse-pointer staff screens', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 960, height: 390 } });

  test('keep mobile navigation and the compact staff masthead', async ({ page }) => {
    await expect(await page.request.post('/api/auth/login', {
      data: { username: 'test.case.manager', password: 'test' },
    })).toBeOK();
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Staff navigation' });
    await expect(nav).toHaveCSS('position', 'fixed');
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
    await expect(page.getByRole('banner').getByText('Staff', { exact: true })).toBeVisible();
    const rounds = page.getByRole('link', { name: 'Medication rounds' });
    await expect(rounds).toBeVisible();
    const bounds = (await rounds.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThan((await nav.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(960);
  });
});
