import { randomUUID } from 'node:crypto';
import type { DayPlan } from '@medspread/contracts';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './patient-fixtures';

test.use({ locale: 'en-GB' });

test.beforeEach(async ({ page }) => {
  const login = await page.request.post('/api/auth/login', { data: { username: 'test.doctor', password: 'test' } });
  expect(login.ok()).toBe(true);
});

function utcDate(offset: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

const key = () => ({ idempotencyKey: randomUUID() });

async function create(page: Page, path: string, data: object) {
  const response = await page.request.post('/api' + path, { data });
  expect(response.status()).toBe(201);
  return response.json();
}

async function enterTime(scope: Page | Locator, label: string, hours: string, minutes: string, meridiem: 'AM' | 'PM') {
  const hour = scope.getByRole('spinbutton', { name: label + ' hour' });
  const minute = scope.getByRole('spinbutton', { name: label + ' minute' });
  const period = scope.getByRole('combobox', { name: label + ' AM/PM' });
  await hour.focus();
  await hour.pressSequentially(hours);
  await expect(hour).toHaveValue(hours);
  await hour.press('Tab');
  await expect(minute).toBeFocused();
  await minute.pressSequentially(minutes);
  await minute.press('Tab');
  await expect(minute).toHaveValue(minutes.padStart(2, '0'));
  await expect(period).toBeFocused();
  await period.press(meridiem === 'AM' ? 'a' : 'p');
  await expect(period).toHaveValue(meridiem);
}

test('updates an existing schedule after pin, unpin and timing edits', async ({ page, trackPatient }) => {
  const date = utcDate(-1);
  const clinic = await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '10:00' } },
  });
  expect(clinic.ok()).toBe(true);
  const { id: patientId } = await create(page, '/patients', { password: 'test', ...key(), name: 'Schedule Update Example', medicationWindow: null });
  trackPatient(patientId);
  const path = '/patients/' + patientId;
  const medication = await create(page, '/medications', {
    name: 'Automatic update medication', strengthForm: '', doseInstructions: '', requiredCount: 2, dailyMaximum: 3,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  });
  const meeting = await create(page, '/meetings', { name: 'Automatic update meeting', startTime: '12:00', durationMinutes: 30 });
  await expect(await page.request.put('/api' + path + '/regimen/' + date, {
    data: { ...key(), medicationId: medication.id, expectedVersion: 1 },
  })).toBeOK();
  await expect(await page.request.put('/api' + path + '/meetings/' + date, {
    data: { ...key(), meetingId: meeting.id, expectedVersion: 2 },
  })).toBeOK();
  await create(page, path + '/days/' + date, key());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const first = page.getByRole('listitem', { name: 'Automatic update medication · Dose 1' });
  const status = page.getByRole('status', { name: 'Schedule updates' });
  const dialog = page.getByRole('dialog', { name: 'Set dose time' });
  await page.goto(path + '/schedule?date=' + date);
  await expect(page.getByText('No schedule generated')).toBeVisible();
  await button('Generate schedule').click();
  await expect(first.getByText('8:00 AM', { exact: true })).toBeVisible();
  await first.getByRole('button', { name: 'Set dose time' }).click();
  await enterTime(dialog, 'Planned time', '8', '30', 'AM');
  await button('Save time').click();
  await expect(first.getByText('8:30 AM', { exact: true })).toBeVisible();
  await expect(status).toHaveText('Schedule updated · 1 dose moved');
  await first.getByRole('button', { name: 'Edit dose time' }).click();
  await button('Use automatic scheduling').click();
  await expect(first.getByText('8:00 AM', { exact: true })).toBeVisible();

  await tab('Events').click();
  await button('Edit Automatic update meeting').click();
  await page.getByLabel('Name', { exact: true }).fill('Renamed meeting');
  const previewRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/schedule-preview')) previewRequests.push(request.url());
  });
  await button('Save event').click();
  await expect(button('Edit Renamed meeting')).toBeVisible();
  expect(previewRequests).toHaveLength(0);
  await tab('Schedule').click();
  await expect(page.getByText('Schedule ready')).toBeVisible();

  await tab('Events').click();
  await button('Edit Renamed meeting').click();
  await enterTime(page, 'Start time', '8', '0', 'AM');
  await button('Save event').click();
  await tab('Schedule').click();
  await expect(first.getByText('8:30 AM', { exact: true })).toBeVisible();
  expect(previewRequests).toHaveLength(1);

  await tab('Medications').click();
  await button('Edit Automatic update medication').click();
  await page.getByLabel('Required daily count').fill('3');
  await button('Save medication').click();
  await expect(status).toContainText('1 dose scheduled');
  await tab('Schedule').click();
  await expect(page.getByRole('listitem', { name: 'Automatic update medication · Dose 3' }).getByText(/^\d{1,2}:\d{2} (AM|PM)$/)).toBeVisible();
});

test('returns visible focus to the round heading after a mouse save without scrolling', async ({ page, trackPatient }, testInfo) => {
  const date = utcDate(-1);
  const { id } = await create(page, '/patients', { ...key(), name: 'Rounds Example', password: 'test', medicationWindow: null });
  trackPatient(id);
  const medication = await create(page, '/medications', {
    name: 'Rounds example medication', strengthForm: '', doseInstructions: '', requiredCount: 2, dailyMaximum: 2,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  });
  await expect(await page.request.put('/api/patients/' + id + '/regimen/' + date, {
    data: { ...key(), medicationId: medication.id, expectedVersion: 1 },
  })).toBeOK();
  await create(page, '/patients/' + id + '/days/' + date, key());
  await page.goto('/staff/rounds?date=' + date);
  const heading = page.getByRole('heading', { name: 'Unscheduled doses' });
  await expect(page.getByRole('heading', { name: 'Medication rounds' })).toBeFocused();
  for (const [width, ordinal] of [[390, 1], [1440, 2]] as const) {
    await page.setViewportSize({ width, height: 900 });
    const action = page.getByRole('button', { name: 'Record outcome for Rounds Example · Rounds example medication · Dose ' + ordinal });
    await action.scrollIntoViewIfNeeded();
    const scrolled = await page.evaluate(() => window.scrollY);
    await action.click();
    const dialog = page.getByRole('dialog', { name: 'Record outcome' });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(action).toBeFocused();
    await action.click();
    await dialog.getByLabel('Outcome').selectOption('refused');
    await dialog.getByRole('button', { name: 'Save outcome' }).click();
    await expect(action).toHaveCount(0);
    await expect(heading).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await expect(heading).toHaveCSS('outline-style', 'solid');
    await expect(heading).toHaveCSS('outline-width', '2px');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath('rounds-after-save-' + width + '.png') });
  }
});

test('plans a patient day, records and corrects outcomes, and inherits ongoing settings', async ({ page, trackPatient }, testInfo) => {
  const activeDay = utcDate(-1);
  const followingDay = utcDate(0);
  await page.clock.setFixedTime(new Date(activeDay + 'T15:00:00Z'));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const summary = page.getByRole('complementary', { name: 'Day summary' });
  const timeline = page.getByRole('region', { name: 'Daily timeline' });
  const meeting = timeline.getByRole('listitem').filter({ hasText: 'Care team check-in' });
  const medicationSlots = timeline.getByRole('listitem').filter({ hasText: 'Training medication' });
  const dose = (ordinal: number) => timeline.getByRole('listitem', { name: 'Training medication · Dose ' + ordinal });
  const dialog = page.getByRole('dialog');
  const patientRow = page.getByRole('list', { name: 'Active patients', exact: true })
    .getByRole('link', { name: /^Taylor Example/ });
  const back = page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Patients', exact: true });
  const openPatient = async () => {
    await patientRow.click();
    await expect(page.getByLabel('Patient day', { exact: true })).toHaveValue(activeDay);
  };

  await page.goto('/');
  expect(await page.evaluate(() => new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12)).toBe(false);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('IANA timezone').fill('UTC');
  await enterTime(page, 'Medication window start', '12', '0', 'AM');
  await page.getByLabel('Medication window start AM/PM').press('Tab');
  await expect(page.getByLabel('Medication window end hour')).toBeFocused();
  await enterTime(page, 'Medication window end', '6', '0', 'PM');
  await enterTime(page, 'Medication window start', '8', '0', 'AM');
  await button('Save clinic settings').click();
  await expect(page.getByText('Settings saved.')).toBeVisible();

  await page.getByRole('link', { name: 'Medications', exact: true }).click();
  await button('Add medication').click();
  await page.getByLabel('Name', { exact: true }).fill('Training medication');
  await page.getByLabel('Required daily count').fill('4');
  await page.getByLabel('Daily maximum').fill('4');
  await tab('Timing').click();
  await page.getByLabel('Minimum interval (minutes)').fill('120');
  await page.getByLabel('Maximum interval (minutes)').fill('240');
  await button('Save medication').click();
  await expect(page.getByText('Training medication', { exact: true })).toBeVisible();
  await expect(page.getByText('4 required daily · 4 maximum', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Events', exact: true }).click();
  await button('Add event').click();
  await page.getByRole('radio', { name: 'Save as a template' }).check();
  await page.getByLabel('Name', { exact: true }).fill('Care team check-in');
  await enterTime(page, 'Start time', '12', '10', 'PM');
  await page.getByLabel('Duration (minutes)').fill('50');
  await button('Save template').click();
  await expect(page.getByText('Care team check-in', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Patients', exact: true }).click();
  await expect(button('Add patient')).toBeEnabled();
  await button('Add patient').press('Enter');
  await expect(page.getByRole('textbox', { name: 'Patient name' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Username' })).toBeFocused();
  await page.getByLabel('Patient name').fill('Taylor Example');
  await page.getByLabel('Password', { exact: true }).fill('test');
  const creatingPatient = page.waitForResponse((response) => response.request().method() === 'POST'
    && response.url().endsWith('/api/patients'));
  await button('Save patient').click();
  const createdPatient = await creatingPatient;
  expect(createdPatient.status()).toBe(201);
  trackPatient((await createdPatient.json()).id);
  const patientHeading = page.getByRole('heading', { level: 1, name: 'Taylor Example' });
  await expect(patientHeading).toBeFocused();
  await expect(page.getByLabel('Patient day', { exact: true })).toHaveValue(activeDay);
  await expect(button('Add patient')).toHaveCount(0);
  await expect(patientRow).toHaveCount(0);
  await back.click();
  await expect(patientRow).toBeFocused();
  await expect(patientRow.getByText('No schedule yet')).toBeVisible();
  await openPatient();
  await expect(page.getByText('No plan exists for this date.')).toBeVisible();
  const creatingDay = page.waitForResponse((response) => response.request().method() === 'POST'
    && response.url().endsWith('/days/' + activeDay));
  await button('Create patient day').click();
  const createdDay = await creatingDay;
  expect(createdDay.status()).toBe(201);
  await expect(button('Generate schedule')).toBeEnabled();
  await back.click();
  await expect(patientRow.getByText('No doses', { exact: true })).toBeVisible();
  await openPatient();
  await expect(page.getByText('No schedule generated')).toBeVisible();
  await expect(page.getByText('Patient day not found.')).toHaveCount(0);
  await expect(button('Generate schedule')).toBeEnabled();
  const readDay = await page.request.get(createdDay.url());
  expect(readDay.status()).toBe(200);
  expect(await readDay.json()).toMatchObject({ id: (await createdDay.json()).id, date: activeDay });

  await tab('Medications').click();
  await button('Add medication').click();
  const medications = page.getByRole('tabpanel', { name: 'Medications' });
  await expect(medications.getByRole('heading', { name: 'Add medication', exact: true })).toBeFocused();
  await expect(medications.getByRole('heading', { name: 'Day regimen' })).toHaveCount(0);
  await expect(button('Add medication')).toHaveCount(0);
  await page.getByLabel('Catalog medication').selectOption({ label: 'Training medication' });
  await expect(page.getByLabel(/Regimen start/)).toHaveCount(0);
  const dateLabel = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(activeDay));
  await expect(page.getByRole('radio', { name: dateLabel + ' only' })).toBeChecked();
  await page.getByRole('radio', { name: 'Also use for future days' }).check();
  await button('Save medication').click();
  await expect(page.getByText('4 required daily', { exact: true })).toBeVisible();
  await button('Edit Training medication').click();
  await expect(medications.getByRole('heading', { name: 'Edit medication', exact: true })).toBeFocused();
  await expect(button('Edit Training medication')).toHaveCount(0);
  await medications.getByRole('tab', { name: 'Details' }).click();
  await medications.getByLabel('Dose instructions').fill('Draft instructions');
  await medications.getByRole('tab', { name: 'Timing' }).click();
  await expect(medications.getByLabel('Minimum interval (minutes)')).toHaveValue('120');
  await tab('Events').click();
  await expect(button('Edit Training medication')).toHaveCount(0);
  await button('Assign from template').click();
  const meetings = page.getByRole('tabpanel', { name: 'Events' });
  await meetings.getByLabel('Catalog event').selectOption({ label: 'Care team check-in' });
  await tab('Medications').click();
  await expect(medications.getByRole('tab', { name: 'Timing', selected: true })).toBeVisible();
  await medications.getByLabel('Maximum interval (minutes)').fill('10');
  await medications.getByRole('tab', { name: 'Details' }).click();
  await medications.getByRole('button', { name: 'Save medication' }).click();
  await expect(medications.getByRole('alert')).toContainText('value.minIntervalMinutes');
  await expect(medications.getByRole('heading', { name: 'Day regimen' })).toHaveCount(0);
  await expect(medications.getByRole('tab', { name: 'Timing', selected: true })).toBeVisible();
  await expect(medications.getByLabel('Maximum interval (minutes)')).toHaveValue('10');
  await medications.getByRole('tab', { name: 'Details' }).click();
  await expect(medications.getByLabel('Dose instructions')).toHaveValue('Draft instructions');
  await medications.getByRole('button', { name: 'Cancel' }).click();
  await expect(button('Edit Training medication')).toBeVisible();
  await expect(medications.getByRole('heading', { name: 'Day regimen' })).toBeFocused();
  await tab('Events').click();
  await expect(meetings.getByLabel('Start time hour')).toHaveValue('12');
  await expect(meetings.getByLabel('Start time AM/PM')).toHaveValue('PM');
  await page.getByRole('radio', { name: 'Also use for future days' }).check();
  await button('Save event').click();
  await tab('Schedule').click();
  await expect(medicationSlots).toHaveCount(4);
  await expect(meeting.getByText('12:10 PM', { exact: true })).toBeVisible();
  const meetingName = meeting.getByText('Care team check-in', { exact: true });
  await expect(meetingName).toBeVisible();
  await expect(meeting.getByText('Event · 50 min', { exact: true })).toBeVisible();
  await expect(summary.getByRole('img')).toHaveAccessibleName(/timed dose/);
  await expect(timeline.getByText(/^Now ·/)).toBeVisible();
  const medicationBackground = await medicationSlots.first().evaluate((slot) => getComputedStyle(slot).backgroundColor);
  await expect(meeting).not.toHaveCSS('background-color', medicationBackground);
  await expect(meeting).toHaveCSS('border-left-width', '0px');
  const cardEdges = await timeline.evaluate((card) => {
    const { left, right } = card.getBoundingClientRect();
    const { borderLeftWidth, borderRightWidth } = getComputedStyle(card);
    return { left: left + parseFloat(borderLeftWidth), right: right - parseFloat(borderRightWidth) };
  });
  const meetingBox = (await meeting.boundingBox())!;
  expect(meetingBox.x).toBeCloseTo(cardEdges.left);
  expect(meetingBox.x + meetingBox.width).toBeCloseTo(cardEdges.right);
  const medicationName = medicationSlots.getByText('Training medication', { exact: true }).first();
  expect((await meetingName.boundingBox())!.x).toBeCloseTo((await medicationName.boundingBox())!.x);
  await tab('Settings').click();
  await expect(button('Edit patient defaults')).toBeVisible();
  await button('Edit daily window').click();
  await enterTime(page, 'Medication window start', '8', '30', 'AM');
  await enterTime(page, 'Medication window end', '7', '00', 'AM');
  await button('Save window').click();
  const rejectedEnd = page.getByRole('group', { name: 'Medication window end validation', exact: true });
  await expect(rejectedEnd).toHaveAccessibleDescription('End must be at or after start.');
  await expect(page.getByLabel('Medication window end hour')).toHaveValue('7');
  await enterTime(page, 'Medication window end', '6', '00', 'PM');
  await button('Save window').click();
  await expect(page.getByText('8:30 AM – 6:00 PM · UTC')).toBeVisible();
  await tab('Schedule').click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.dataset.textSize = 'large'; });
  const jumpToTimeline = page.getByRole('link', { name: 'Jump to daily timeline' });
  await expect(jumpToTimeline).toBeVisible();
  expect((await jumpToTimeline.boundingBox())!.y).toBeLessThan((await timeline.boundingBox())!.y);
  await jumpToTimeline.press('Enter');
  const timelineHeading = timeline.getByRole('heading', { name: 'Daily timeline' });
  await expect(timelineHeading).toBeFocused();
  await expect(timelineHeading).toBeInViewport();

  const doseActions = dose(1).getByRole('button');
  const actionsWrap = await doseActions.evaluateAll(([first, ...rest]) => !!first && rest.some((button) =>
    button.getBoundingClientRect().top >= first.getBoundingClientRect().bottom));
  expect(actionsWrap).toBe(true);
  await doseActions.first().focus();
  for (let index = 0; index < await doseActions.count(); index++) {
    const action = doseActions.nth(index);
    await expect(action).toBeFocused();
    expect(await action.evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      const row = button.closest('li')!.getBoundingClientRect();
      const style = getComputedStyle(button);
      const outline = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return bounds.left - outline >= row.left && bounds.right + outline <= row.right;
    }), await action.getAttribute('aria-label') ?? await action.innerText()).toBe(true);
    if (index + 1 < await doseActions.count()) await page.keyboard.press('Tab');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { document.documentElement.dataset.textSize = 'small'; });
  await expect(jumpToTimeline).toBeHidden();
  await dose(1).getByRole('button', { name: 'Set dose time' }).click();
  await enterTime(dialog, 'Planned time', '9', '0', 'AM');
  await dialog.getByRole('button', { name: 'Save time' }).click();
  await expect(dose(1).getByText(/^Time set for \w{3} \d{1,2}, (\d{4}, )?9:00 AM$/)).toBeVisible();
  await dose(1).getByRole('button', { name: 'Edit dose time' }).click();
  await dialog.getByRole('button', { name: 'Use automatic scheduling' }).click();
  await expect(dose(1).getByText('Time set for ', { exact: false })).toHaveCount(0);

  // Generating today plans from now, so generate before the window opens to get the whole day.
  await page.clock.setFixedTime(new Date(activeDay + 'T07:00:00Z'));
  await button('Generate schedule').click();
  await expect(page.getByText('Schedule ready')).toBeVisible();
  await page.clock.setFixedTime(new Date(activeDay + 'T15:00:00Z'));
  await expect(medicationSlots.locator('.timeline-slot-heading').filter({ hasText: /^\d{1,2}:\d{2} (?:AM|PM)$/ })).toHaveCount(4);
  await expect(button('Apply schedule')).toHaveCount(0);
  await back.click();
  await expect(patientRow.getByText('0 of 4 given')).toBeVisible();
  await expect(patientRow.getByText('Schedule not generated')).toHaveCount(0);

  const ready: DayPlan = await (await page.request.get(createdDay.url())).json();
  const first = ready.obligations.find(({ ordinal }) => ordinal === 1)!;
  const precise = await page.request.post('/api/doses/' + first.id + '/events', {
    data: { status: 'given', occurredAt: activeDay + 'T08:12:37.123Z', expectedVersion: ready.version, idempotencyKey: randomUUID() },
  });
  expect(precise.status()).toBe(201);
  await page.reload();
  await expect(patientRow.getByText('1 of 4 given')).toBeVisible();
  await openPatient();
  const actual = 'Actual ' + activeDay + ' 8:12:37.123 AM +00:00';
  const timelineActual = timeline.getByText(/^(?:Loading )?Actual\b/i);
  await expect(timeline.locator('.status-tag[data-status="given"]')).toHaveText('Given at 8:12 AM');
  await expect(dose(1).locator('.status-tag')).toHaveText('Given at 8:12 AM');
  await expect(timelineActual).toHaveCount(0);

  const correctDose = dose(1).getByRole('button', { name: 'Correct' });
  await expect.soft(correctDose).toHaveText('');
  await expect.soft(correctDose.locator('svg')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dose checklist' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Training medication · Dose 2' })).toHaveCount(1);
  await expect(dose(2)).toHaveAccessibleDescription(/^Planned .*Not recorded yet/);
  await expect(dose(2).getByText('Pending', { exact: true })).toHaveCount(0);
  for (const viewport of [{ width: 1280, height: 900 }, { width: 320, height: 844 }]) {
    await page.setViewportSize(viewport);
    const pending = dose(2);
    const heading = (await pending.getByRole('heading').boundingBox())!;
    const given = (await pending.getByRole('button', { name: 'Given' }).boundingBox())!;
    if (viewport.width === 320) expect(given.y).toBeGreaterThanOrEqual(heading.y + heading.height);
    else expect(given.x).toBeGreaterThanOrEqual(heading.x + heading.width);
    for (const action of await pending.getByRole('button').all()) {
      await expect(action).toBeVisible();
      const bounds = (await action.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  await dose(2).getByRole('button', { name: 'View record' }).click();
  await dialog.getByRole('button', { name: 'Record outcome' }).click();
  await dialog.getByLabel('Outcome').selectOption('delayed');
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(dose(2).getByText('Delayed', { exact: true })).toBeVisible();

  for (const [ordinal, outcome] of [[3, 'Missed'], [4, 'Refused']] as const) {
    await dose(ordinal).getByRole('button', { name: outcome, exact: true }).click();
    await dialog.getByRole('button', { name: 'Save outcome' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(timelineHeading).toBeFocused();
    await expect(dose(ordinal).getByText(outcome, { exact: true })).toBeVisible();
  }
  await back.click();
  for (const status of ['1 delayed', '1 missed', '1 refused']) {
    await expect(patientRow.getByText(status, { exact: true })).toBeVisible();
  }
  await openPatient();

  await dose(2).getByRole('button', { name: 'Correct' }).click();
  await dialog.getByLabel('Outcome').selectOption('missed');
  await dialog.getByRole('button', { name: 'Save correction' }).click();
  await expect(dose(2).getByText('Missed', { exact: true })).toBeVisible();
  await back.click();
  await expect(patientRow.getByText('2 missed', { exact: true })).toBeVisible();
  await expect(patientRow.getByText('1 refused', { exact: true })).toBeVisible();
  await expect(patientRow.getByText('1 of 4 given')).toBeVisible();
  await openPatient();

  await dose(1).getByRole('button', { name: 'Correct' }).click();
  const hour = dialog.getByLabel('Given at hour');
  await expect(hour).toHaveValue('8');
  await hour.press('Tab');
  await expect(dialog.getByLabel('Given at minute')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByLabel('Given at AM/PM')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByLabel('Notes (optional)')).toBeFocused();
  await dialog.getByLabel('Notes (optional)').fill('Verified time');
  await dialog.getByRole('button', { name: 'Save correction' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(timeline.locator('.status-tag[data-status="given"]')).toHaveText('Given at 8:12 AM');
  await expect(timelineActual).toHaveCount(0);

  await page.setViewportSize({ width: 1280, height: 900 });
  expect((await summary.boundingBox())!.x).toBeGreaterThan((await timeline.boundingBox())!.x);
  await page.screenshot({ path: testInfo.outputPath('daily-desktop.png'), fullPage: true });
  await back.click();
  const name = patientRow.getByText('Taylor Example', { exact: true });
  const spread = patientRow.getByRole('img', { name: /timed doses/ });
  const count = patientRow.getByText('1 of 4 given', { exact: true });
  await expect(spread).toBeVisible();
  await expect(patientRow.locator('progress')).toHaveCount(0);
  expect((await spread.boundingBox())!.x).toBeGreaterThan((await name.boundingBox())!.x);
  expect((await count.boundingBox())!.x).toBeGreaterThan((await spread.boundingBox())!.x);
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await spread.boundingBox())!.y).toBeGreaterThan((await name.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await openPatient();
  await expect(medicationSlots).toHaveCount(4);
  expect((await summary.boundingBox())!.y).toBeGreaterThan((await timeline.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: testInfo.outputPath('daily-mobile.png'), fullPage: true });

  await page.getByLabel('Patient day', { exact: true }).fill(followingDay);
  await button('Create patient day').click();
  await expect(meeting.getByText('12:10 PM', { exact: true })).toBeVisible();
  await expect(medicationSlots).toHaveCount(4);
  await tab('Settings').click();
  await expect(page.getByText('8:00 AM – 6:00 PM · UTC')).toBeVisible();

  await page.getByLabel('Patient day', { exact: true }).fill(activeDay);
  await expect(tab('Settings')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Settings' }).getByText('8:30 AM – 6:00 PM · UTC', { exact: true })).toBeVisible();
  await expect(page.getByText('Daily window 8:30 AM – 6:00 PM', { exact: true })).toBeVisible();
  await tab('Schedule').click();
  await dose(1).getByRole('button', { name: 'View record' }).click();
  await expect(dialog.getByText(actual)).toHaveCount(2);
  await expect(dialog.getByText('Verified time')).toBeVisible();
  await expect(dialog.getByText(/Correction/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dose(1).getByRole('button', { name: 'View record' })).toBeFocused();

  await tab('Settings').click();
  await button('Edit patient defaults').click();
  const defaults = page.getByRole('tabpanel', { name: 'Settings' });
  await enterTime(defaults, 'Medication window start', '8', '0', 'AM');
  await enterTime(defaults, 'Medication window end', '7', '0', 'PM');
  await button('Save patient').click();
  await expect(button('Save patient')).toHaveCount(0);
  await back.click();
  await expect(patientRow).toHaveAccessibleDescription(/Patient default window 8:00 AM – 7:00 PM/);
  await expect(patientRow.getByText('1 of 4 given')).toBeVisible();

  await openPatient();
  await tab('Settings').click();
  await button('Archive patient').click();
  await expect(button('Confirm archive')).toBeVisible();
  await button('Confirm archive').click();
  await expect(button('Archive patient')).toHaveCount(0);
  await tab('Schedule').click();
  await expect(medicationSlots).toHaveCount(4);
  await back.click();
  // The section opens so that focus can return to the archived row.
  const archivedRow = page.getByRole('list', { name: 'Archived patients', exact: true })
    .getByRole('link', { name: /^Taylor Example/ });
  await expect(archivedRow.getByText('Archived', { exact: true })).toBeVisible();
  await expect(archivedRow).toBeFocused();
});

test('reveals the first invalid medication field and saves row drafts across tabs', async ({ page }) => {
  const addTarget = (name: string) => page.request.post('/api/medications', { data: {
    name, strengthForm: '', doseInstructions: '', requiredCount: 0, dailyMaximum: 1,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  } });
  const target = await addTarget('Tab validation target');
  const other = await addTarget('Tab validation other target');
  expect(target.status()).toBe(201);
  expect(other.status()).toBe(201);
  const { id: targetId } = await target.json();
  const { id: otherId } = await other.json();
  const focusErrors: string[] = [];
  const writes: object[] = [];
  page.on('console', (message) => {
    if (message.text().includes('not focusable')) focusErrors.push(message.text());
  });
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/medications')) writes.push(request.postDataJSON());
  });

  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const save = button('Save medication');
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await page.goto('/');
  await page.getByRole('link', { name: 'Medications', exact: true }).click();
  await button('Add medication').click();
  await expect(page.getByRole('heading', { name: 'Add medication', level: 1 })).toBeFocused();
  await expect(page.getByRole('region', { name: 'Medications', exact: true })).toHaveCount(0);
  await tab('Timing').click();
  await button('Add window').click();
  await enterTime(page, 'Window start', '8', '0', 'AM');
  await tab('Separation').click();
  await button('Add separation').click();
  await tab('Details').click();
  await page.getByLabel('Strength and form').fill('Example form');
  await page.getByLabel('Dose instructions').fill('Example instructions');
  await save.click();
  await expect(tab('Basics')).toHaveAttribute('aria-selected', 'true');
  await expect(name).toBeFocused();
  await name.fill('Tab validation medication');
  await page.getByLabel('Required daily count').fill('1');
  await page.getByLabel('Daily maximum').fill('1');
  await save.click();
  await expect(tab('Timing')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Window end hour')).toBeFocused();
  await expect(page.getByLabel('Window start hour')).toHaveValue('8');
  await enterTime(page, 'Window end', '10', '0', 'AM');
  await button('Add fixed time').click();
  await enterTime(page, 'Fixed time', '9', '30', 'AM');
  await save.click();
  await expect(tab('Separation')).toHaveAttribute('aria-selected', 'true');
  const targetSelect = page.getByRole('combobox', { name: 'Separate from' });
  await expect(targetSelect).toBeFocused();
  expect(writes).toEqual([]);
  await targetSelect.selectOption(targetId);
  await page.getByLabel('Minimum separation (minutes)').fill('30');
  await tab('Timing').click();
  await enterTime(page, 'Window end', '7', '00', 'AM');
  await tab('Basics').click();
  await save.click();
  await expect(tab('Timing')).toHaveAttribute('aria-selected', 'true');
  const invalidTime = (label: string) => page.getByRole('group', { name: label + ' validation', exact: true });
  await expect(invalidTime('Window end')).toHaveAccessibleDescription('End must be at or after start.');
  await expect(page.getByLabel('Window end hour')).toHaveValue('7');
  await enterTime(page, 'Window end', '10', '00', 'AM');

  const timeRow = (label: string, index: number) =>
    page.getByRole('group', { name: label, exact: true }).nth(index);

  await button('Add window').click();
  await enterTime(timeRow('Window start', 1), 'Window start', '8', '00', 'AM');
  await enterTime(timeRow('Window end', 1), 'Window end', '7', '00', 'AM');
  await button('Add window').click();
  await enterTime(timeRow('Window start', 2), 'Window start', '1', '00', 'PM');
  await enterTime(timeRow('Window end', 2), 'Window end', '2', '00', 'PM');
  await save.click();
  await expect(invalidTime('Window end')).toHaveAccessibleDescription('End must be at or after start.');
  await button('Remove window 2').click();
  await expect(invalidTime('Window end')).toHaveCount(0);
  await expect(page.getByLabel('Window end hour').last()).toHaveValue('2');
  await button('Remove window 2').click();

  for (const [hour, minute] of [['9', '30'], ['10', '00'], ['11', '00']] as const) {
    await button('Add fixed time').click();
    await enterTime(timeRow('Fixed time', await page.getByLabel('Fixed time hour').count() - 1), 'Fixed time', hour, minute, 'AM');
  }
  await save.click();
  await expect(page.getByRole('group', { name: 'Fixed times', exact: true })).toHaveAccessibleDescription('Fixed times cannot exceed the required count.');
  await expect(invalidTime('Fixed time').first()).toHaveAccessibleDescription('Fixed times must be unique.');
  await expect(invalidTime('Fixed time').last()).toHaveAccessibleDescription('Fixed time must be inside an allowed window.');
  await button('Remove fixed time 2').click();
  await expect(invalidTime('Fixed time')).toHaveCount(1);
  await expect(invalidTime('Fixed time').getByLabel('Fixed time hour')).toHaveValue('11');
  await expect(page.getByText('Fixed times must be unique.', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Fixed time hour').nth(1)).toHaveValue('10');
  await button('Remove fixed time 2').click();
  await expect(invalidTime('Fixed time')).toHaveAccessibleDescription('Fixed time must be inside an allowed window.');
  await expect(invalidTime('Fixed time').getByLabel('Fixed time hour')).toHaveValue('11');
  await enterTime(invalidTime('Fixed time'), 'Fixed time', '9', '30', 'AM');
  await save.click();
  await expect(invalidTime('Fixed time')).toHaveAccessibleDescription('Fixed times must be unique.');
  await button('Remove fixed time 2').click();

  await tab('Separation').click();
  await button('Add separation').click();
  await targetSelect.last().selectOption(targetId);
  await page.getByLabel('Minimum separation (minutes)').last().fill('45');
  await button('Add separation').click();
  await targetSelect.last().selectOption(otherId);
  await page.getByLabel('Minimum separation (minutes)').last().fill('60');
  await save.click();
  await expect(targetSelect.nth(1)).toHaveAccessibleDescription('Use one separation rule per target medication.');
  await button('Remove separation 2').click();
  await expect(targetSelect.last()).toHaveValue(otherId);
  await expect(targetSelect.last()).toHaveAccessibleDescription('');
  await expect(page.getByText('Use one separation rule per target medication.', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Minimum separation (minutes)').last()).toHaveValue('60');
  await button('Remove separation 2').click();

  await tab('Basics').click();
  await save.click();
  await expect(page.getByText('Tab validation medication', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Medications', level: 1 })).toBeFocused();
  expect(writes.slice(-1)).toEqual([{
    name: 'Tab validation medication', strengthForm: 'Example form', doseInstructions: 'Example instructions',
    requiredCount: 1, dailyMaximum: 1, minIntervalMinutes: null, maxIntervalMinutes: null,
    allowedWindows: [{ start: '08:00', end: '10:00' }], fixedTimes: ['09:30'],
    windowTimingPreference: 'prefer-start',
    separations: [{ medicationId: targetId, minimumMinutes: 30 }],
  }]);
  expect(focusErrors).toEqual([]);
});

test('adjusts the remaining day after a late wake and a late administration', async ({ page, trackPatient }, testInfo) => {
  const date = utcDate(-1);
  const clinic = await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '18:00' } },
  });
  expect(clinic.ok()).toBe(true);
  const patientName = 'Day Adjustment Example';
  const { id: patientId } = await create(page, '/patients', { password: 'test', ...key(), name: patientName, medicationWindow: null });
  trackPatient(patientId);
  const { id: medicationId } = await create(page, '/medications', {
    name: 'Adjustment example medication', strengthForm: '', doseInstructions: '',
    requiredCount: 2, dailyMaximum: 2, minIntervalMinutes: 120, maxIntervalMinutes: null,
    allowedWindows: [], fixedTimes: [], separations: [],
  });
  const patientPath = '/patients/' + patientId;
  const regimen = await page.request.put('/api' + patientPath + '/regimen/' + date, {
    data: { ...key(), expectedVersion: 1, medicationId },
  });
  expect(regimen.ok()).toBe(true);
  const created: DayPlan = await create(page, patientPath + '/days/' + date, key());
  const read = async (): Promise<DayPlan> => (await page.request.get('/api/days/' + created.id)).json();
  const openDay = async () => {
    await page.getByRole('link', { name: patientName }).click();
    await page.getByLabel('Patient day', { exact: true }).fill(date);
  };
  const dialog = page.getByRole('dialog', { name: 'Plan again' });
  const adjust = page.getByRole('button', { name: 'Plan again' });
  const resume = dialog.getByLabel('Plan again from hour');
  const submit = dialog.getByRole('button', { name: 'Plan again and save' });
  await page.goto('/patients');
  await openDay();
  await page.getByRole('button', { name: 'Generate schedule', exact: true }).click();
  await expect(page.getByText('Schedule ready')).toBeVisible();
  await adjust.click();
  await expect(resume).toHaveValue('8');
  await expect(dialog.getByText('End of day remains 6:00 PM.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(adjust).toBeFocused();
  await adjust.click();
  await enterTime(dialog, 'Plan again from', '9', '17', 'AM');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: testInfo.outputPath('adjustment-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(submit).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('adjustment-mobile.png') });
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Schedule from 9:17 AM')).toBeVisible();
  const firstSchedule = await read();
  expect(firstSchedule.obligations.map(({ currentPlannedAt }) => currentPlannedAt).sort())
    .toEqual([date + 'T09:30:00.000Z', date + 'T18:00:00.000Z']);

  await page.reload();
  await expect(page.getByText('Schedule from 9:17 AM')).toBeVisible();
  const first = firstSchedule.obligations.find(({ currentPlannedAt }) => currentPlannedAt === date + 'T09:30:00.000Z')!;
  const given = page.getByRole('listitem', { name: 'Adjustment example medication · Dose ' + first.ordinal });
  const timeline = page.getByRole('region', { name: 'Daily timeline' });
  await given.getByRole('button', { name: 'Given', exact: true }).click();
  const record = page.getByRole('dialog', { name: 'Record outcome' });
  await enterTime(record, 'Given at', '1', '17', 'PM');
  const timeBox = record.getByRole('group', { name: 'Given at' }).locator('.time-segments');
  expect(await timeBox.evaluate((box) => ({
    border: getComputedStyle(box).borderTopWidth,
    outline: getComputedStyle(box).outlineStyle,
    innerBorders: [...box.querySelectorAll('input, select')].map((input) => getComputedStyle(input).borderTopWidth),
    innerOutlines: [...box.querySelectorAll('input, select')].map((input) => getComputedStyle(input).outlineStyle),
  }))).toEqual({ border: '1px', outline: 'solid', innerBorders: ['0px', '0px', '0px'], innerOutlines: ['none', 'none', 'none'] });
  await page.screenshot({ path: testInfo.outputPath('record-outcome-mobile.png') });
  await record.getByLabel('Given at AM/PM').press('Tab');
  await expect(record.getByLabel('Notes (optional)')).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: testInfo.outputPath('record-outcome-desktop.png') });
  await record.getByRole('button', { name: 'Save outcome' }).click();
  await expect(record).toHaveCount(0);
  await expect(timeline.locator('.status-tag[data-status="given"]')).toHaveText('Given at 1:17 PM');
  await expect(given.locator('.status-tag')).toHaveText('Given at 1:17 PM');
  await expect(timeline.getByText(/^(?:Loading )?Actual\b/i)).toHaveCount(0);
  await expect(page.getByText('Schedule ready')).toBeVisible();
  await expect(page.getByText('Schedule from 9:17 AM')).toBeVisible();
  await expect(timeline.getByRole('listitem').getByText('6:00 PM', { exact: true })).toBeVisible();
  const replanned = await read();
  expect(replanned.obligations.find(({ id }) => id === first.id))
    .toMatchObject({ status: 'given', currentPlannedAt: first.currentPlannedAt, originalScheduledAt: first.originalScheduledAt });
  const pending = replanned.obligations.find(({ id }) => id !== first.id)!;
  expect(pending.currentPlannedAt).toBe(date + 'T18:00:00.000Z');
  await given.getByRole('button', { name: 'View record' }).click();
  await expect(page.getByRole('dialog', { name: 'Dose record' })
    .getByText('Actual ' + date + ' 1:17:00 PM +00:00')).toBeVisible();
});

test('plans today from the current time when it is generated after the window opens', async ({ page, trackPatient }) => {
  const date = utcDate(0);
  await page.clock.setFixedTime(new Date(date + 'T14:10:30Z'));
  await expect(await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '20:00' } },
  })).toBeOK();
  const patient = await create(page, '/patients', { password: 'test', ...key(), name: 'Afternoon Example', medicationWindow: null });
  trackPatient(patient.id);
  const medication = await create(page, '/medications', {
    name: 'Afternoon example medication', strengthForm: '', doseInstructions: '', requiredCount: 3, dailyMaximum: 3,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  });
  await expect(await page.request.put('/api/patients/' + patient.id + '/regimen/' + date, {
    data: { ...key(), medicationId: medication.id, expectedVersion: 1 },
  })).toBeOK();
  const day = await create(page, '/patients/' + patient.id + '/days/' + date, key());

  await page.goto('/patients/' + patient.id + '/schedule?date=' + date);
  await page.getByRole('button', { name: 'Generate schedule', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Schedule status' }).getByText('Schedule from', { exact: false })).toBeVisible();
  const saved: DayPlan = await (await page.request.get('/api/days/' + day.id)).json();
  expect(saved.scheduleFrom).toBe(date + 'T14:11:00.000Z');
  expect(saved.obligations).toHaveLength(3);
  for (const { currentPlannedAt } of saved.obligations) {
    expect(Date.parse(currentPlannedAt!)).toBeGreaterThanOrEqual(Date.parse(saved.scheduleFrom!));
  }
});

test('generates a full-day schedule around an unrelated recorded dose', async ({ page, trackPatient }) => {
  const date = utcDate(-1);
  const recordedAt = date + 'T11:30:00.000Z';
  const patientName = 'Full Day Example';
  const spacedName = 'Spaced example medication';
  const recordedName = 'Given example medication';
  const clinic = await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '06:00', end: '22:00' } },
  });
  expect(clinic.ok()).toBe(true);
  const { id: patientId } = await create(page, '/patients', { password: 'test', ...key(), name: patientName, medicationWindow: null });
  trackPatient(patientId);
  const patientPath = '/patients/' + patientId;
  for (const [name, requiredCount, minIntervalMinutes, expectedVersion] of [
    [spacedName, 4, 240, 1], [recordedName, 1, null, 2],
  ] as const) {
    const { id: medicationId } = await create(page, '/medications', {
      name, strengthForm: '', doseInstructions: '', requiredCount, dailyMaximum: requiredCount,
      minIntervalMinutes, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
    });
    const regimen = await page.request.put('/api' + patientPath + '/regimen/' + date, {
      data: { ...key(), medicationId, expectedVersion },
    });
    expect(regimen.ok()).toBe(true);
  }
  const day: DayPlan = await create(page, patientPath + '/days/' + date, key());
  const recorded = day.obligations.find(({ medication }) => medication.rules.name === recordedName)!;
  await create(page, '/doses/' + recorded.id + '/events', {
    ...key(), expectedVersion: day.version, status: 'given', occurredAt: recordedAt,
  });

  await page.goto('/patients');
  await page.getByRole('link', { name: new RegExp('^' + patientName) }).click();
  await page.getByLabel('Patient day', { exact: true }).fill(date);
  await page.getByRole('button', { name: 'Generate schedule', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Schedule status' }).getByText('Schedule ready', { exact: true })).toBeVisible();
  const timeline = page.getByRole('region', { name: 'Daily timeline' });
  for (const ordinal of [1, 2, 3, 4]) {
    const dose = timeline.getByRole('listitem', { name: spacedName + ' · Dose ' + ordinal });
    await expect(dose.getByText(/^\d{1,2}:\d{2} (AM|PM)$/)).toBeVisible();
  }
  const response = await page.request.get('/api/days/' + day.id);
  expect(response.ok()).toBe(true);
  const saved: DayPlan = await response.json();
  const times = saved.obligations.filter(({ medication }) => medication.rules.name === spacedName)
    .map(({ currentPlannedAt }) => Date.parse(currentPlannedAt!)).sort((a, b) => a - b);
  expect(times).toHaveLength(4);
  expect(times[0]).toBeLessThan(Date.parse(recordedAt));
  for (let index = 1; index < times.length; index += 1) {
    expect(times[index]! - times[index - 1]!).toBeGreaterThanOrEqual(4 * 60 * 60_000);
  }
});

test('compares a delayed start on a narrow schedule before applying it', async ({ page, trackPatient }) => {
  const date = utcDate(-1);
  await expect(await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '18:00' } },
  })).toBeOK();
  const patient = await create(page, '/patients', { password: 'test', ...key(), name: 'Preview Example', medicationWindow: null });
  trackPatient(patient.id);
  const path = '/patients/' + patient.id;
  const medication = await create(page, '/medications', {
    name: 'Preview example with a long medication name', strengthForm: '', doseInstructions: '', requiredCount: 2, dailyMaximum: 2,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  });
  await expect(await page.request.put('/api' + path + '/regimen/' + date, {
    data: { ...key(), medicationId: medication.id, expectedVersion: 1 },
  })).toBeOK();
  const day = await create(page, path + '/days/' + date, key());
  await page.goto(path + '/schedule?date=' + date);
  const generate = page.getByRole('button', { name: 'Generate schedule' });
  await expect(generate).toHaveClass(/primary/);
  await generate.click();
  await expect(page.getByText('Schedule ready')).toBeVisible();
  await expect(generate).toHaveCount(0);
  const saved: DayPlan = await (await page.request.get('/api/days/' + day.id)).json();
  const first = saved.obligations.find(dose => dose.ordinal === 1)!;
  await create(page, '/doses/' + first.id + '/events', { ...key(), status: 'delayed', expectedVersion: saved.version });
  await page.reload();
  await page.getByRole('button', { name: 'Recalculate all remaining doses' }).click();
  await expect(page.getByText('Schedule ready')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.dataset.textSize = 'large'; });
  const trigger = page.getByRole('button', { name: 'Try a change' });
  const dialog = page.getByRole('dialog', { name: 'Try a change' });
  await trigger.press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Try a change' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole('checkbox').check();
  await enterTime(dialog, 'Plan from', '9', '0', 'AM');
  await dialog.getByRole('button', { name: 'Preview schedule' }).click();
  await expect(dialog.getByRole('img')).toHaveCount(2);
  await expect(dialog.getByRole('heading', { name: 'Proven optimal schedule', exact: true })).toBeVisible();
  const proposed = dialog.getByRole('img', { name: /^Proposed, .*1 delayed/ });
  await expect(proposed.locator('[data-node="delayed"]')).toHaveCSS('outline-style', 'solid');
  await expect(dialog.getByRole('row', { name: /Dose 1.*8:00 AM.*9:00 AM.*\+1 h/ })).toBeVisible();
  await expect(dialog.getByRole('row', { name: /Dose 2.*No change/ })).toBeVisible();
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Schedule from 9:00 AM')).toBeVisible();
  await expect(trigger).toBeFocused();

  await page.getByRole('button', { name: 'Plan again' }).click();
  const adjustment = page.getByRole('dialog', { name: 'Plan again' });
  await enterTime(adjustment, 'Plan again from', '11', '0', 'PM');
  await adjustment.getByRole('button', { name: 'Plan again and save' }).click();
  await expect(adjustment.getByText('Previous scheduled times are still shown.')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'View timing conflicts' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Timing conflicts', exact: true })).toBeFocused();
});

test('hands an unrecorded dose over to the next clinic day and records it in rounds', async ({ page, trackPatient }) => {
  const date = utcDate(-1);
  await expect(await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '18:00' } },
  })).toBeOK();
  const name = 'Handover Example';
  const { id: patientId } = await create(page, '/patients', { password: 'test', ...key(), name, medicationWindow: null });
  trackPatient(patientId);
  const { id: medicationId } = await create(page, '/medications', {
    name: 'Handover example medication', strengthForm: '', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  });
  const path = '/patients/' + patientId;
  await expect(await page.request.put('/api' + path + '/regimen/' + date, {
    data: { ...key(), expectedVersion: 1, medicationId },
  })).toBeOK();
  await create(page, path + '/days/' + date, key());

  // Generating today plans from now, so generate before the window opens to get the whole day.
  await page.clock.setFixedTime(new Date(date + 'T07:00:00Z'));
  await page.goto(path + '/schedule?date=' + date);
  await page.getByRole('button', { name: 'Generate schedule', exact: true }).click();
  await expect(page.getByText('Schedule ready')).toBeVisible();
  await page.clock.setFixedTime(new Date(date + 'T23:50:00Z'));
  await page.goto('/staff/handoff');
  const unrecorded = page.getByRole('region', { name: 'Yesterday’s unrecorded doses' });
  const dose = unrecorded.getByRole('link', { name: name + ' · Handover example medication · Dose 1' });
  await expect(unrecorded.getByText(utcDate(-2))).toBeVisible();
  const loading = unrecorded.getByText('Loading yesterday’s doses…');
  await expect(loading).toBeHidden();
  await expect(dose).toHaveCount(0);

  await page.clock.setFixedTime(new Date(utcDate(0) + 'T00:05:00Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dose).toBeVisible();
  await unrecorded.getByRole('link', { name: 'Record in yesterday’s rounds' }).click();
  await expect(page.getByLabel('Clinic date')).toHaveValue(date);
  await page.getByRole('button', { name: 'Record outcome for ' + name + ' · Handover example medication · Dose 1' }).click();
  const record = page.getByRole('dialog', { name: 'Record outcome' });
  await expect(record.getByRole('spinbutton', { name: 'Given at hour' })).toHaveValue('');
  await enterTime(record, 'Given at', '8', '15', 'AM');
  await record.getByRole('button', { name: 'Save outcome' }).click();
  await expect(record).toHaveCount(0);
  await page.goto('/staff/handoff');
  await expect(unrecorded.getByText('Previous clinic day')).toBeVisible();
  await expect(loading).toBeHidden();
  await expect(dose).toHaveCount(0);
});

test('names why a dose recorded in rounds leaves no room and links to the schedule', async ({ page, trackPatient }) => {
  const date = utcDate(-1);
  await expect(await page.request.put('/api/clinic-settings', {
    data: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '12:00' } },
  })).toBeOK();
  const { id } = await create(page, '/patients', { ...key(), name: 'Blocked Example', password: 'test', medicationWindow: null });
  trackPatient(id);
  const medication = await create(page, '/medications', {
    name: 'Blocked example medication', strengthForm: '', doseInstructions: '', requiredCount: 2, dailyMaximum: 2,
    minIntervalMinutes: 240, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  });
  await expect(await page.request.put('/api/patients/' + id + '/regimen/' + date, {
    data: { ...key(), medicationId: medication.id, expectedVersion: 1 },
  })).toBeOK();
  const day: DayPlan = await create(page, '/patients/' + id + '/days/' + date, key());
  const proposal = await create(page, '/days/' + day.id + '/schedule-preview', { ...key(), expectedVersion: day.version });
  await expect(await page.request.post('/api/days/' + day.id + '/schedule-apply', {
    data: { ...key(), expectedVersion: day.version, proposalId: proposal.id },
  })).toBeOK();

  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/staff/rounds?date=' + date);
  await page.getByRole('button', { name: 'Record outcome for Blocked Example · Blocked example medication · Dose 1' }).click();
  const dialog = page.getByRole('dialog', { name: 'Record outcome' });
  await enterTime(dialog, 'Given at', '11', '0', 'AM');
  await dialog.getByRole('button', { name: 'Save outcome' }).click();
  const notice = page.getByRole('region', { name: 'Schedule update' });
  await expect(notice.getByText('Dose record saved.')).toBeVisible();
  await expect(notice.getByText('Blocked example medication needs 4 h between doses. 1 dose can’t fit before 12:00 PM.')).toBeVisible();
  await expect(notice.getByRole('button', { name: /Retry/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await notice.getByRole('link', { name: 'Open patient schedule' }).click();
  await expect(page.getByLabel('Patient day', { exact: true })).toHaveValue(date);
  await expect(page.getByRole('heading', { level: 1, name: 'Blocked Example' })).toBeVisible();
});
