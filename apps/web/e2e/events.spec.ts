import { randomUUID } from 'node:crypto';
import type { ScheduledEvent } from '@medspread/contracts';
import { expect, type Page } from '@playwright/test';
import { test } from './patient-fixtures';

const saturday = '2099-01-03';
const monday = '2099-01-05';
const laterMonday = '2099-01-12';
const key = () => ({ idempotencyKey: randomUUID() });

test.beforeEach(async ({ page }) => {
  await expect(await page.request.post('/api/auth/login', {
    data: { username: 'test.doctor', password: 'test' },
  })).toBeOK();
});

async function createPatient(page: Page, name: string, track: (id: string) => void) {
  const created = await page.request.post('/api/patients', { data: { ...key(), name, password: 'test', medicationWindow: null } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  track(id);
  return id as string;
}

const eventsUrl = (id: string, date: string) => '/patients/' + id + '/meetings?date=' + date;

async function createDay(page: Page, id: string, date: string) {
  const response = await page.request.post('/api/patients/' + id + '/days/' + date, { data: key() });
  expect(response.status()).toBe(201);
  return response.json();
}

async function fillEvent(page: Page, name: string, hour = '9') {
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Start time hour').fill(hour);
  await page.getByLabel('Start time minute').fill('00');
  await page.getByLabel('Start time AM/PM').selectOption('AM');
  await page.getByLabel('Duration (minutes)').fill('30');
}

test('weekday events from a template stay off Saturday patient days', async ({ page, trackPatient }) => {
  const patient = await createPatient(page, 'Weekday Event Patient', trackPatient);
  const name = 'Weekday therapy';
  await page.goto('/meetings?date=' + saturday);
  await page.getByRole('button', { name: 'Add event', exact: true }).click();
  await page.getByRole('radio', { name: 'Save as a template' }).check();
  await fillEvent(page, name);
  await page.getByRole('button', { name: 'Weekdays', exact: true }).click();
  await page.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit ' + name }).click();
  await expect(page.getByRole('button', { name: 'Add event', exact: true })).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.getByRole('button', { name: 'Save event', exact: true })).toHaveCSS('background-color', 'rgb(15, 95, 83)');
  await page.goto(eventsUrl(patient, saturday));
  await page.getByRole('button', { name: 'Assign from template' }).click();
  await page.getByLabel('Catalog event').selectOption({ label: name });
  await expect(page.getByRole('checkbox', { name: 'Monday' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Saturday' })).not.toBeChecked();
  await page.getByLabel('Name', { exact: true }).fill('   ');
  await page.getByRole('button', { name: 'Save event' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveAccessibleDescription(/>=1 characters/);
  await expect(page.getByLabel('Start time hour')).toHaveValue('9');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Save event' }).click();
  await expect(page.getByRole('button', { name: 'Edit ' + name })).toBeVisible();
  const weekend = await createDay(page, patient, saturday);
  expect(weekend.meetings).toEqual([]);
  const next = await createDay(page, patient, monday);
  expect(next.meetings).toMatchObject([{ rules: { name } }]);
});

test('custom events refresh saved days and weekly exceptions affect only the selected date', async ({ page, trackPatient }) => {
  const first = await createPatient(page, 'Custom Event First', trackPatient);
  const second = await createPatient(page, 'Custom Event Second', trackPatient);
  const other = await createPatient(page, 'Custom Event Excluded', trackPatient);
  const oneOff = 'Selected patient visit';
  const weekly = 'Clinic workshop';
  await createDay(page, first, monday);
  await page.goto(eventsUrl(first, monday));
  await page.getByRole('link', { name: 'Add event' }).click();
  await expect(page.getByLabel('Event date')).toHaveValue(monday);
  await expect(page.getByRole('radio', { name: 'One patient' })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Patient', exact: true })).toHaveValue(first);
  await page.getByRole('radio', { name: 'Selected patients' }).check();
  await page.getByLabel('Custom Event First', { exact: true }).check();
  await page.getByLabel('Custom Event Second', { exact: true }).check();
  await fillEvent(page, oneOff);
  await page.getByRole('button', { name: 'Schedule event' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Event saved.' })).toContainText('until staff review and refresh them');
  await page.getByRole('link', { name: 'Back to patient events' }).click();
  await expect(page.getByRole('button', { name: 'Edit ' + oneOff })).toHaveCount(0);
  await page.getByRole('button', { name: 'Review refresh' }).click();
  await page.getByRole('button', { name: 'Refresh inherited settings' }).click();
  await page.getByRole('button', { name: 'Edit ' + oneOff }).click();
  await expect(page.getByText('This patient and date only.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Manage scheduled event' })).toBeVisible();
  await expect(page.getByText('Also use for future days')).toHaveCount(0);
  expect((await createDay(page, second, monday)).meetings).toMatchObject([{ rules: { name: oneOff } }]);
  expect((await createDay(page, other, monday)).meetings).toEqual([]);

  await page.goto('/meetings?date=' + monday);
  await page.getByRole('button', { name: 'Add event' }).click();
  await page.getByRole('radio', { name: 'All active patients' }).check();
  await expect(page.getByText('Includes patients added later.')).toBeVisible();
  await page.getByRole('radio', { name: 'Weekly' }).check();
  await page.getByRole('button', { name: 'Weekdays', exact: true }).click();
  await fillEvent(page, weekly, '10');
  await page.getByRole('button', { name: 'Schedule event' }).click();
  await expect(page.getByRole('button', { name: 'Edit ' + weekly })).toBeVisible();

  await page.getByRole('button', { name: 'Edit ' + weekly }).click();
  await expect(page.getByRole('radio', { name: 'This occurrence', exact: true })).toBeChecked();
  await page.getByLabel('Start time hour').fill('11');
  await page.getByRole('button', { name: 'Save changes' }).click();
  const weeklyRow = page.getByRole('listitem').filter({ hasText: weekly });
  await expect(weeklyRow.getByRole('heading', { name: weekly })).toBeVisible();
  await expect(weeklyRow.locator('time')).toHaveText('11:00 AM');
  await expect(weeklyRow.getByText(/30 min · Weekly/)).toBeVisible();
  const late = await createPatient(page, 'Later Custom Event Patient', trackPatient);
  expect((await createDay(page, late, monday)).meetings).toMatchObject([{ rules: { name: weekly, startTime: '11:00' } }]);

  await page.getByRole('button', { name: 'Cancel ' + weekly }).click();
  await expect(page.getByText(new RegExp('Cancel ' + weekly + '.*' + monday + '.*All active patients'))).toBeVisible();
  await page.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(page.getByText('All active patients · Occurrence cancelled')).toBeVisible();
  expect((await createDay(page, late, laterMonday)).meetings).toMatchObject([{ rules: { name: weekly, startTime: '10:00' } }]);

  // This fixture shares the suite's temporary database with later specs.
  const response = await page.request.get('/api/events');
  await expect(response).toBeOK();
  const rows: ScheduledEvent[] = await response.json();
  const event = rows.find(({ revisions }) => revisions[0]?.definition?.name === weekly)!;
  await expect(await page.request.put('/api/events/' + event.id, {
    data: { ...key(), expectedVersion: event.version, scope: 'future', date: monday, definition: null },
  })).toBeOK();
});

test('monthly events keep their calendar-day anchor after an off-date edit', async ({ page, trackPatient }) => {
  const patient = await createPatient(page, 'Monthly Event Patient', trackPatient);
  const startDate = '2099-01-31';
  const name = 'Monthly check-in';
  await page.goto(eventsUrl(patient, startDate));
  await page.getByRole('link', { name: 'Add event' }).click();
  await expect(page.getByRole('radio', { name: 'Schedule an event' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Once' })).toBeChecked();
  await fillEvent(page, name);
  await page.getByRole('radio', { name: 'Monthly' }).check();
  await expect(page.getByText(/Months without that day are skipped/)).toBeVisible();
  await page.getByRole('button', { name: 'Schedule event' }).click();
  await expect(page.getByText(/Monthly · Day 31/)).toBeVisible();
  expect((await createDay(page, patient, startDate)).meetings).toMatchObject([{ rules: { name, startTime: '09:00' } }]);
  expect((await createDay(page, patient, '2099-02-28')).meetings).toEqual([]);

  await page.getByLabel('Clinic date').fill('2099-02-15');
  await page.getByRole('button', { name: 'Edit ' + name }).click();
  await expect(page.getByRole('radio', { name: 'This occurrence', exact: true })).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'This and future occurrences' })).toBeChecked();
  await expect(page.getByText(/Repeats on day 31 of each month/)).toBeVisible();
  await expect(page.getByLabel('Applies from')).toHaveValue('2099-02-15');
  await page.getByLabel('Start time hour').fill('11');
  await page.getByRole('button', { name: 'Save changes' }).click();
  const monthlyRow = page.getByRole('listitem').filter({ hasText: '30 min · Monthly · Day 31' });
  await expect(monthlyRow.getByRole('heading', { name })).toBeVisible();
  await expect(monthlyRow.locator('time')).toHaveText('11:00 AM');

  expect((await createDay(page, patient, '2099-03-30')).meetings).toEqual([]);
  expect((await createDay(page, patient, '2099-03-31')).meetings).toMatchObject([{ rules: { name, startTime: '11:00' } }]);
});

test.describe('phone with large text', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('shows event validation beside the input and keeps the draft', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('medspread:text-size', 'large'));
    await page.goto('/meetings?date=' + monday);
    await page.getByRole('button', { name: 'Add event', exact: true }).click();
    await page.getByRole('radio', { name: 'Selected patients' }).check();
    await fillEvent(page, '   ');
    const save = page.getByRole('button', { name: 'Schedule event' });
    await save.click();
    await expect(page.getByRole('group', { name: 'Patients', exact: true })).toHaveAccessibleDescription('Choose at least one patient.');
    const name = page.getByLabel('Name', { exact: true });
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(name).toHaveAccessibleDescription(/>=1 characters/);
    await expect(page.getByLabel('Duration (minutes)')).toHaveValue('30');
    await expect(page.locator('html')).toHaveCSS('font-size', '20px');
    expect((await save.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});
