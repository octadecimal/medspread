import type { CareRequest, ClinicSettings, DayPlan, Patient } from '@medspread/contracts';
import { expect } from '@playwright/test';
import { test } from './patient-fixtures';

test('walks through a realistic seeded clinic shift and overnight handoff', async ({ page, trackPatient }) => {
  test.skip(process.env.MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS !== '1', 'Requires the development Debug tools.');
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
  await page.goto('/settings');
  const debug = page.getByRole('region', { name: 'Debug', exact: true });
  const names = new Set([
    'Demo Patient', 'Elena Alvarez', 'Marcus Chen', 'Hannah Brooks', 'Devon Ramirez', 'Maya Patel', 'Noah Lindqvist',
    'Sofia Kowalski', 'Caleb Washington', 'Grace Osei', 'Owen Gallagher', 'Priya Subramanian', 'Lucas Morales', 'Avery Kim',
  ]);

  async function trackSeededPatients() {
    const response = await page.request.get('/api/patients');
    await expect(response).toBeOK();
    const patients: Patient[] = await response.json();
    for (const { name, id } of patients) {
      if (names.has(name)) trackPatient(id);
    }
  }

  // The seed records Elena's correction only when her first Diazepam is already due, so it depends on the clinic time.
  async function elenaCorrected(seedStarted: number, seedFinished: number) {
    const settings = await page.request.get('/api/clinic-settings');
    await expect(settings).toBeOK();
    const { timezone }: ClinicSettings = await settings.json();
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(seedStarted);
    const patients: Patient[] = await (await page.request.get('/api/patients')).json();
    const elena = patients.find(({ name }) => name === 'Elena Alvarez')!;
    const response = await page.request.get(`/api/patients/${elena.id}/days/${date}`);
    await expect(response).toBeOK();
    const { obligations }: DayPlan = await response.json();
    const first = obligations.filter(({ medication }) => medication.rules.name === 'Diazepam')
      .sort((a, b) => a.currentPlannedAt!.localeCompare(b.currentPlannedAt!))[0]!;
    const planned = Date.parse(first.currentPlannedAt!);
    if (planned <= seedStarted) expect(first.status).toBe('refused');
    if (planned > seedFinished) expect(first.status).toBe('pending');
    return first.status === 'refused';
  }

  try {
    const seedStarted = Date.now();
    await debug.getByRole('button', { name: 'Seed clinic' }).click();
    await expect(debug.getByRole('status')).toHaveText('Clinic dataset is ready for today.');
    const seedFinished = Date.now();
    await trackSeededPatients();
    const corrected = await elenaCorrected(seedStarted, seedFinished);
    await expect(await page.request.post('/api/auth/login', {
      data: { username: 'dr.elena.morales', password: 'test' },
    })).toBeOK();

    await page.getByRole('link', { name: 'medspread' }).click();
    const attention = page.getByRole('region', { name: 'Needs attention' });
    const conflict = attention.getByRole('listitem').filter({ hasText: 'Hannah Brooks' });
    await expect(conflict).toContainText('Schedule needs updating');
    const clinic = page.getByRole('region', { name: 'Clinic day' });
    await expect(clinic.getByRole('img', { name: /timed doses/ })).toBeVisible();
    const assigned = page.getByRole('region', { name: 'Assigned requests' });
    const worklist = (await attention.boundingBox())!;
    expect((await assigned.boundingBox())!.x).toBeGreaterThan(worklist.x + worklist.width);
    const openRounds = page.getByRole('link', { name: 'Open rounds' });
    const beforeRefresh = await openRounds.boundingBox();
    let finishRead!: () => void;
    const holdRead = new Promise<void>(resolve => { finishRead = resolve; });
    await page.route('**/api/patient-day-summaries?*', async route => {
      await holdRead;
      await route.continue();
    }, { times: 1 });
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    try {
      await refresh.click();
      await expect(page.getByText('Refreshing today’s schedules…')).toBeVisible();
      expect((await attention.boundingBox())!.y).toBe(worklist.y);
      expect(await openRounds.boundingBox()).toEqual(beforeRefresh);
    } finally {
      finishRead();
    }
    await expect(refresh).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    expect((await assigned.boundingBox())!.y).toBeGreaterThan((await page.getByRole('region', { name: 'Coming up' }).boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('link', { name: 'Shift handoff' }).click();
    const corrections = page.getByRole('region', { name: 'Corrected outcomes' });
    const overnight = corrections.getByRole('listitem').filter({ hasText: 'Marcus Chen' });
    await expect(overnight).toContainText('Before correction · Given at');
    await expect(overnight).toContainText('After correction · Given at');
    const elenaCorrection = corrections.getByRole('listitem').filter({ hasText: 'Elena Alvarez' });
    if (corrected) await expect(elenaCorrection).toContainText('After correction · Refused');
    else await expect(elenaCorrection).toHaveCount(0);
    const requests = page.getByRole('region', { name: 'Open requests' });
    await expect(requests.getByText('Grilled Cheese replacement', { exact: false })).toBeVisible();
    await expect(requests.getByText('I woke up at 11:30 AM', { exact: false })).toBeVisible();

    await overnight.getByRole('link', { name: 'Marcus Chen' }).click();
    await expect(page.getByRole('heading', { name: 'Marcus Chen' })).toBeVisible();
    await expect(page).toHaveURL(/\/schedule\?date=\d{4}-\d{2}-\d{2}#dose-/);
    const ownerSchedule = page.url();
    await page.getByRole('tab', { name: 'Activity' }).click();
    const marcusActivity = page.getByRole('list', { name: 'Activity entries' });
    await expect(marcusActivity.locator('h3 time').first()).toBeVisible();
    const correction = marcusActivity.getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: 'Corrected outcome' }) })
      .filter({ has: page.getByText('Given', { exact: true }) });
    await expect(correction).toContainText('Trazodone');
    await correction.getByRole('link', { name: 'Open dose record' }).click();
    await expect(page).toHaveURL(ownerSchedule);

    await page.getByRole('link', { name: 'medspread' }).click();
    await page.getByRole('link', { name: 'Medication rounds' }).click();
    await expect(page.getByRole('heading', { name: 'Medication rounds' })).toBeVisible();
    const devonDose = page.getByRole('listitem').filter({ hasText: 'Devon Ramirez' }).filter({ hasText: 'Hydroxyzine' });
    await expect(devonDose).toHaveCount(2);
    const record = devonDose.first().getByRole('button', { name: /Record outcome for Devon Ramirez/ });
    await expect(record).toBeEnabled();
    await record.focus();
    await page.keyboard.press('Enter');
    const outcomeDialog = page.getByRole('dialog');
    await expect(outcomeDialog.getByRole('button', { name: 'Save outcome' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(outcomeDialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Medication rounds' })).toBeFocused();
    const date = await page.getByLabel('Clinic date').inputValue();

    await page.getByRole('link', { name: 'Back to Today' }).click();
    await page.getByRole('link', { name: 'Groups', exact: true }).click();
    const relapseGroup = page.locator('details').filter({ hasText: 'Relapse Prevention Group' }).filter({ hasText: '2:00 PM' });
    await relapseGroup.locator('summary').click();
    const roster = relapseGroup.getByRole('list', { name: 'Expected participants' });
    const attendance = roster.getByRole('combobox', { name: 'Attendance for Devon Ramirez' });
    await attendance.selectOption('attended');
    await roster.getByRole('button', { name: 'Save attendance for Devon Ramirez' }).click();
    await expect(page.getByText('Attendance saved for Devon Ramirez.')).toBeVisible();
    await page.reload();
    await relapseGroup.locator('summary').click();
    await expect(attendance).toHaveValue('attended');
    await roster.getByRole('link', { name: 'Devon Ramirez' }).click();

    await page.getByRole('tab', { name: 'Week' }).click();
    const week = page.getByRole('tabpanel', { name: 'Week' });
    await expect(week.getByRole('link', { name: /Open schedule for/ })).toHaveCount(7);
    const savedDay = week.getByRole('region').filter({ has: page.getByRole('heading', { name: 'Scheduled events' }) });
    await expect(savedDay).toContainText('Relapse Prevention Group');
    await expect(savedDay).toContainText('Acamprosate');
    await expect(savedDay).toContainText('Planned');
    await savedDay.getByRole('link', { name: /Open schedule for/ }).click();
    const patientPath = new URL(page.url()).pathname.replace(/\/schedule$/, '');
    const dayPath = '/api' + patientPath + '/days/' + date;
    const beforeResponse = await page.request.get(dayPath);
    await expect(beforeResponse).toBeOK();
    const before: DayPlan = await beforeResponse.json();
    const group = before.meetings.find(({ rules }) => rules.name === 'Relapse Prevention Group')!;
    expect(group.rules.startTime).toBe('14:00');

    await page.getByRole('button', { name: 'Preview changes' }).click();
    const preview = page.getByRole('dialog', { name: 'Preview schedule changes' });
    await preview.getByRole('checkbox', { name: 'Set a resume time' }).check();
    await preview.getByRole('spinbutton', { name: 'Resume medications at hour' }).fill('11');
    await preview.getByRole('spinbutton', { name: 'Resume medications at minute' }).fill('30');
    await preview.getByRole('combobox', { name: 'Resume medications at AM/PM' }).selectOption('AM');
    await preview.getByRole('combobox', { name: 'Move event' }).selectOption(group.id);
    await preview.getByRole('spinbutton', { name: 'New event start hour' }).fill('3');
    await preview.getByRole('button', { name: 'Preview schedule' }).click();
    const comparison = preview.getByRole('table', { name: 'Schedule comparison' });
    const groupChange = comparison.getByRole('row').filter({ hasText: 'Relapse Prevention Group' });
    await expect(groupChange).toContainText('2:00 PM');
    await expect(groupChange).toContainText('3:00 PM');
    await expect(comparison.getByRole('row').filter({ hasText: 'Resume medications' })).toContainText('11:30 AM');
    const stillSaved = await page.request.get(dayPath);
    await expect(stillSaved).toBeOK();
    expect(await stillSaved.json()).toEqual(before);

    await preview.getByRole('button', { name: 'Apply changes' }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText('Schedule from 11:30 AM')).toBeVisible();
    const afterResponse = await page.request.get(dayPath);
    await expect(afterResponse).toBeOK();
    const after: DayPlan = await afterResponse.json();
    expect(after.version).toBe(before.version + 1);
    expect(after.meetings.find(({ id }) => id === group.id)).toMatchObject({
      source: 'day', rules: { ...group.rules, startTime: '15:00' },
    });
    expect(after.obligations.every(({ currentPlannedAt }) => currentPlannedAt && currentPlannedAt >= after.scheduleFrom!)).toBe(true);

    await page.getByRole('tab', { name: 'Activity' }).click();
    const applied = page.getByRole('list', { name: 'Activity entries' }).getByRole('listitem').filter({ hasText: 'Schedule applied' }).first();
    await applied.getByRole('link', { name: 'Open patient schedule' }).click();
    await expect(page.getByRole('tab', { name: 'Schedule', selected: true })).toBeVisible();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: 'Login as Demo Patient' }).click();
    await expect(page.getByRole('heading', { name: 'My Day' })).toBeVisible();
    await expect(page.getByText('Check-In with Care Coordinator')).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: 'Login as Demo Staff' }).click();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  } finally {
    const response = await page.request.get('/api/staff/requests/all');
    await expect(response).toBeOK();
    const requests: CareRequest[] = await response.json();
    for (const { id, status, patientName } of requests) {
      if (!names.has(patientName) || status === 'completed' || status === 'approved' || status === 'rejected') continue;
      if ('visitorName' in requests.find((r) => r.id === id)!) {
        await expect(await page.request.put('/api/staff/requests/' + id, { data: { status: 'approved' } })).toBeOK();
        continue;
      }
      if (status === 'sent') await expect(await page.request.put('/api/staff/requests/' + id, { data: { status: 'in-progress' } })).toBeOK();
      await expect(await page.request.put('/api/staff/requests/' + id, { data: { status: 'completed' } })).toBeOK();
    }
  }
});
