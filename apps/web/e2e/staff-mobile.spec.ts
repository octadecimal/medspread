import { randomUUID } from 'node:crypto';
import type { DayPlan } from '@medspread/contracts';
import { expect, type APIResponse, type Page } from '@playwright/test';
import { test } from './patient-fixtures';
import { openBusyToday } from './today-fixtures';

async function created(response: Promise<APIResponse>) {
  const result = await response;
  await expect(result).toBeOK();
  return await result.json() as { id: string };
}

// Yesterday's doses are past their planned time on any clock, so both show a Record button on that day.
async function patientWithPastDoses(page: Page) {
  const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const name = 'Record From Today ' + randomUUID().slice(0, 8);
  const patient = await created(page.request.post('/api/patients', {
    data: { name, password: 'test', medicationWindow: null, idempotencyKey: randomUUID() },
  }));
  const medication = await created(page.request.post('/api/medications', {
    data: {
      name: name + ' medication', strengthForm: '', doseInstructions: '', requiredCount: 2, dailyMaximum: 2,
      minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
    },
  }));
  await expect(await page.request.put('/api/patients/' + patient.id + '/regimen/' + date, {
    data: { medicationId: medication.id, expectedVersion: 1, idempotencyKey: randomUUID() },
  })).toBeOK();
  const day = await created(page.request.post('/api/patients/' + patient.id + '/days/' + date, {
    data: { idempotencyKey: randomUUID() },
  }));
  const proposal = await page.request.post('/api/days/' + day.id + '/schedule-preview', {
    data: { expectedVersion: 1, idempotencyKey: randomUUID() },
  });
  await expect(proposal).toBeOK();
  const { id: proposalId, result } = await proposal.json() as { id: string; result: { inputVersion: number } };
  await expect(await page.request.post('/api/days/' + day.id + '/schedule-apply', {
    data: { proposalId, expectedVersion: result.inputVersion, idempotencyKey: randomUUID() },
  })).toBeOK();
  return { id: patient.id, name, date };
}

test('records outcomes from Today at phone width with the keyboard', async ({ page, trackPatient }, testInfo) => {
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
  await expect(await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '19:00' } },
  })).toBeOK();
  const { id, name, date } = await patientWithPastDoses(page);
  trackPatient(id);
  // Today shows one clinic day, so read it from the next morning's point of view of yesterday.
  await page.clock.setFixedTime(new Date(date + 'T23:30:00Z'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const attention = page.getByRole('region', { name: 'Needs attention' });
  const record = (ordinal: number) => attention.getByRole('button', {
    name: new RegExp('^Record · ' + name + ' · .* · Dose ' + ordinal + ' · '),
  });
  const dialog = page.getByRole('dialog', { name: 'Record outcome' });
  await expect(record(1)).toBeVisible();
  const bounds = (await record(1).boundingBox())!;
  expect(bounds.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath('today-record-phone.png'), fullPage: true });

  await record(1).press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Record outcome' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(record(1)).toBeFocused();

  await record(1).press('Enter');
  await dialog.getByLabel('Outcome').selectOption('missed');
  await page.screenshot({ path: testInfo.outputPath('today-record-dialog-phone.png') });
  await dialog.getByRole('button', { name: 'Save outcome' }).press('Enter');
  await expect(record(1)).toHaveCount(0);
  await expect(record(2)).toBeFocused();
  await expect(page).toHaveURL('/');

  await record(2).press('Enter');
  await dialog.getByLabel('Outcome').selectOption('refused');
  await dialog.getByRole('button', { name: 'Save outcome' }).press('Enter');
  await expect(record(2)).toHaveCount(0);
  await expect(attention.getByRole('link', { name, exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: testInfo.outputPath('today-after-record-desktop.png'), fullPage: true });
});

test('opens rounds at the first round with work and stays there after recording', async ({ page, trackPatient }, testInfo) => {
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
  await expect(await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '19:00' } },
  })).toBeOK();
  const { id, name, date } = await patientWithPastDoses(page);
  trackPatient(id);
  const { obligations, version } = await (await page.request.get('/api/patients/' + id + '/days/' + date)).json() as DayPlan;
  const first = obligations.find(({ ordinal }) => ordinal === 1);
  await expect(await page.request.post('/api/doses/' + first!.id + '/events', {
    data: { expectedVersion: version, status: 'refused', idempotencyKey: randomUUID() },
  })).toBeOK();
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto('/staff/rounds?date=' + date);

  const action = page.getByRole('button', { name: new RegExp('^Record outcome for ' + name + ' .* Dose 2$') });
  const round = page.locator('.rounds-page section').filter({ has: action });
  const title = round.getByRole('heading');
  await expect(page.getByText('Finished rounds')).toBeInViewport();
  await expect(title).toBeInViewport();
  await expect(action).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const label = await title.textContent();
  await page.screenshot({ path: testInfo.outputPath('rounds-phone.png') });

  await action.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Record outcome' });
  await dialog.getByLabel('Outcome').selectOption('refused');
  const kept = page.getByRole('region', { name: label!, exact: true }).getByRole('heading');
  await dialog.getByRole('button', { name: 'Save outcome' }).press('Enter');
  await expect(kept).toBeFocused();
  await expect(kept).toBeInViewport();
  await expect(page.getByRole('button', { name: new RegExp('^Record outcome for ' + name) })).toHaveCount(0);
  await expect(page.getByText('Updating the remaining schedule…')).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(412);
});

test('keeps rounds still while a given dose updates the schedule', async ({ page, trackPatient }) => {
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
  await expect(await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '19:00' } },
  })).toBeOK();
  const { id, name, date } = await patientWithPastDoses(page);
  trackPatient(id);
  // Hold the schedule update so the page can be measured while it runs.
  let finish!: () => void;
  const held = new Promise<void>((resolve) => { finish = resolve; });
  await page.route('**/schedule-preview', async (route) => { await held; await route.continue(); });
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto('/staff/rounds?date=' + date);

  const action = page.getByRole('button', { name: new RegExp('^Record outcome for ' + name + ' .* Dose 1$') });
  const round = page.locator('.rounds-page section').filter({ has: action });
  const label = (await round.getByRole('heading').textContent())!;
  const title = page.getByRole('region', { name: label, exact: true }).getByRole('heading');
  const before = (await title.boundingBox())!.y;
  await action.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Record outcome' });
  await dialog.getByRole('spinbutton', { name: 'Given at hour' }).fill('8');
  await dialog.getByRole('spinbutton', { name: 'Given at minute' }).fill('0');
  await dialog.getByLabel('Given at AM/PM').selectOption('AM');
  await dialog.getByRole('button', { name: 'Save outcome' }).press('Enter');

  const updates = page.getByRole('status', { name: 'Schedule updates' });
  await expect(updates).toContainText('Updating the remaining schedule…');
  await expect(title).toBeFocused();
  expect((await title.boundingBox())!.y).toBe(before);
  finish();
  await expect(updates).not.toContainText('Updating the remaining schedule…');
  await expect(page.getByRole('button', { name: 'Refresh rounds' })).toBeEnabled();
  expect((await title.boundingBox())!.y).toBe(before);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('folds Today at 412px so the next round stays in reach', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 412, height: 915 });
  const { day, attention, upcoming } = await openBusyToday(page);
  const rows = attention.locator('.today-person');
  const more = attention.getByRole('button', { name: 'Show 2 more patients 4 more past planned time' });
  await expect(more).toBeVisible();
  await expect(rows.filter({ visible: true })).toHaveCount(3);
  await expect(attention.getByRole('button', { name: /^Record/ })).toHaveCount(6);
  await expect(upcoming.getByRole('listitem')).toHaveCount(7);
  await expect(upcoming).toContainText('Showing 7 of 14 upcoming doses.');
  await expect(day.getByRole('img')).toHaveCount(0);
  // Reading order matches what is on screen.
  const tops = await Promise.all([day, page.getByRole('link', { name: 'Open yesterday’s rounds' }), attention, upcoming]
    .map(async (part) => (await part.boundingBox())!.y));
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  // The next round starts within two screens.
  expect(tops[3]!).toBeLessThan(2 * 915);
  await page.screenshot({ path: testInfo.outputPath('today-folded-phone.png'), fullPage: true });

  await day.getByRole('button', { name: 'Show day chart' }).press('Enter');
  await expect(day.getByRole('img')).toBeVisible();
  await expect(day.getByRole('button', { name: 'Hide day chart' })).toHaveAttribute('aria-expanded', 'true');
  await more.press('Enter');
  await expect(rows.filter({ visible: true })).toHaveCount(5);
  await expect(attention.getByRole('button', { name: 'Show fewer patients' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(412);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(attention.getByRole('button', { name: /patients$/ })).toHaveCount(0);
  await expect(day.getByRole('button')).toHaveCount(0);
  await expect(upcoming.getByRole('listitem')).toHaveCount(10);
});

test('moves focus past folded late doses to a visible Record button', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  const { attention, summaries } = await openBusyToday(page);
  const summary = summaries[2]!;
  if (!('day' in summary)) throw new Error('No stubbed day');
  const obligation = summary.day.obligations.find(({ id }) => id === '2-10')!;
  const ownerDay = {
    ...summary.day, id: 'day', patientId: '2', patientVersion: 1, version: 1, windowSource: 'clinic', medications: [],
    meetings: [], refreshReview: null, scheduleCarryForward: [], scheduleFrom: null,
    medicationWindow: { start: '08:00', end: '18:00' },
  };
  await page.route('/api/patients/2/days/' + summary.day.date, (route) => route.fulfill({ json: ownerDay }));
  await page.route('/api/doses/2-10/events', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fulfill({ json: { ownerDay, obligation, latestEventId: null, effectiveEventId: null, receivingDays: [], events: [] } });
      return;
    }
    obligation.status = 'missed';
    await route.fulfill({ json: {
      event: { id: 'event', obligationId: '2-10', status: 'missed', occurredAt: null, receivingDate: null },
      obligation, ownerDayVersion: 2, scheduleStatusBeforeRecord: 'approved',
    } });
  });
  const record = (name: string, time: string) => attention.getByRole('button', { name: new RegExp('^Record · ' + name + ' · .* · ' + time + '$') });
  await expect(attention.getByRole('button', { name: /^Show 2 more patients/ })).toBeVisible();
  await record('Sam Example', '10:00 AM').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Record outcome' });
  await dialog.getByLabel('Outcome').selectOption('missed');
  await dialog.getByRole('button', { name: 'Save outcome' }).press('Enter');
  await expect(record('Sam Example', '10:00 AM')).toHaveCount(0);
  await expect(record('Alex Example', '8:00 AM')).toBeFocused();
});

test('keeps the yesterday link large enough to touch on a wider screen', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 900, height: 900 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openBusyToday(page);
  const link = page.getByRole('link', { name: 'Open yesterday’s rounds' });
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await context.close();
});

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
  const patientRow = page.getByRole('link', { name: new RegExp('^' + patientName) });
  await page.setViewportSize({ width: 412, height: 800 });
  const search = page.getByRole('searchbox', { name: 'Find a patient' });
  await search.fill('mobile staff example');
  await expect(page.getByRole('status').filter({ hasText: /match/ })).toBeVisible();
  const clear = page.getByRole('button', { name: 'Clear', exact: true });
  for (const control of [search, clear, page.getByRole('button', { name: 'Add patient' })]) {
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(412);
  await clear.click();
  await expect(search).toBeFocused();
  await page.setViewportSize({ width: 320, height: 360 });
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
