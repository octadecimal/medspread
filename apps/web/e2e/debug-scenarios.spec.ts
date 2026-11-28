import type { CareRequest, DayPlan, Patient } from '@medspread/contracts';
import { expect } from '@playwright/test';
import { test } from './patient-fixtures';

test('walks through a seeded clinic shift and overnight handoff', async ({ page, trackPatient }) => {
  test.skip(process.env.MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS !== '1', 'Requires the development Debug tools.');
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
  await page.goto('/settings');
  const debug = page.getByRole('region', { name: 'Debug', exact: true });
  const names = new Set(['Demo Avery Reed', 'Demo Casey Brooks', 'Demo Morgan Ellis', 'Demo Riley Chen']);

  async function trackSeededPatients() {
    const response = await page.request.get('/api/patients');
    await expect(response).toBeOK();
    const patients: Patient[] = await response.json();
    for (const { name, id } of patients) {
      if (names.has(name)) trackPatient(id);
    }
  }

  try {
    await debug.getByRole('button', { name: 'Seed demo clinic' }).click();
    await expect(debug.getByRole('status')).toHaveText('Demo clinic is ready for today.');
    await trackSeededPatients();
    await debug.getByRole('button', { name: 'Seed overnight handoff' }).click();
    await expect(debug.getByRole('status')).toHaveText('Overnight handoff is ready.');
    await trackSeededPatients();

    await page.getByRole('link', { name: 'medspread' }).click();
    const attention = page.getByRole('region', { name: 'Needs attention' });
    const conflict = attention.getByRole('listitem').filter({ hasText: 'Demo Casey Brooks' });
    await expect(conflict).toContainText('Schedule needs updating');
    await page.getByRole('link', { name: 'Shift handoff' }).click();
    const corrections = page.getByRole('region', { name: 'Corrected outcomes' });
    const overnight = corrections.getByRole('listitem').filter({ hasText: 'Demo Riley Chen' });
    await expect(overnight).toContainText('Before correction · Given at');
    await expect(overnight).toContainText('After correction · Given at');
    await expect(corrections.getByRole('listitem').filter({ hasText: 'Demo Avery Reed' })).toContainText('After correction · Refused');
    const requests = page.getByRole('region', { name: 'Open requests' });
    await expect(requests.getByText('Grilled Cheese replacement', { exact: false })).toBeVisible();
    await expect(requests.getByText('I woke up at 11:30 AM', { exact: false })).toBeVisible();

    await overnight.getByRole('link', { name: 'Demo Riley Chen' }).click();
    await expect(page.getByRole('heading', { name: 'Demo Riley Chen' })).toBeVisible();
    await expect(page).toHaveURL(/\/schedule\?date=\d{4}-\d{2}-\d{2}#dose-/);
    const ownerSchedule = page.url();
    await page.getByRole('tab', { name: 'Activity' }).click();
    const rileyActivity = page.getByRole('list', { name: 'Activity entries' });
    const correction = rileyActivity.getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: 'Corrected outcome' }) })
      .filter({ has: page.getByText('Given', { exact: true }) });
    await expect(correction).toContainText('Demo overnight tablet');
    await correction.getByRole('link', { name: 'Open dose record' }).click();
    await expect(page).toHaveURL(ownerSchedule);

    await page.getByRole('link', { name: 'medspread' }).click();
    await page.getByRole('link', { name: 'Medication rounds' }).click();
    await expect(page.getByRole('heading', { name: 'Medication rounds' })).toBeVisible();
    const morganDose = page.getByRole('listitem').filter({ hasText: 'Demo Morgan Ellis' }).filter({ hasText: 'Demo practice tablet' });
    await expect(morganDose).toHaveCount(2);
    await expect(morganDose.first().getByRole('button', { name: /Record outcome for Demo Morgan Ellis/ })).toBeEnabled();
    const date = await page.getByLabel('Clinic date').inputValue();

    await page.getByRole('link', { name: 'Back to Today' }).click();
    await page.getByRole('link', { name: 'Groups', exact: true }).click();
    const afternoon = page.locator('details').filter({ hasText: 'Demo afternoon group' });
    await afternoon.locator('summary').click();
    const roster = afternoon.getByRole('list', { name: 'Expected participants' });
    await expect(roster.getByRole('link', { name: 'Demo Avery Reed' })).toBeVisible();
    const attendance = roster.getByRole('combobox', { name: 'Attendance for Demo Morgan Ellis' });
    await attendance.selectOption('attended');
    await roster.getByRole('button', { name: 'Save attendance for Demo Morgan Ellis' }).click();
    await expect(page.getByText('Attendance saved for Demo Morgan Ellis.')).toBeVisible();
    await page.reload();
    await afternoon.locator('summary').click();
    await expect(attendance).toHaveValue('attended');
    await roster.getByRole('link', { name: 'Demo Morgan Ellis' }).click();

    await page.getByRole('tab', { name: 'Week' }).click();
    const week = page.getByRole('tabpanel', { name: 'Week' });
    const savedDay = week.getByRole('region').filter({ has: page.getByRole('heading', { name: 'Scheduled events' }) });
    await expect(savedDay).toContainText('Demo afternoon group');
    await expect(savedDay).toContainText('Demo practice tablet');
    await expect(savedDay).toContainText('Planned');
    await savedDay.getByRole('link', { name: /Open schedule for/ }).click();
    const patientPath = new URL(page.url()).pathname.replace(/\/schedule$/, '');
    const dayPath = '/api' + patientPath + '/days/' + date;
    const beforeResponse = await page.request.get(dayPath);
    await expect(beforeResponse).toBeOK();
    const before: DayPlan = await beforeResponse.json();
    const group = before.meetings.find(({ rules }) => rules.name === 'Demo afternoon group')!;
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
    const groupChange = comparison.getByRole('row').filter({ hasText: 'Demo afternoon group' });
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
    const applied = page.getByRole('list', { name: 'Activity entries' }).getByRole('listitem').filter({ hasText: 'Schedule applied' });
    await applied.getByRole('link', { name: 'Open patient schedule' }).click();
    await expect(page.getByRole('tab', { name: 'Schedule', selected: true })).toBeVisible();
  } finally {
    const response = await page.request.get('/api/staff/requests/all');
    await expect(response).toBeOK();
    const requests: CareRequest[] = await response.json();
    for (const { id, status, patientName } of requests) {
      if (!names.has(patientName) || status === 'completed') continue;
      if (status === 'sent') await expect(await page.request.put('/api/staff/requests/' + id, { data: { status: 'in-progress' } })).toBeOK();
      await expect(await page.request.put('/api/staff/requests/' + id, { data: { status: 'completed' } })).toBeOK();
    }
  }
});
