import type { ClinicSettings, Patient, PatientDaySummary } from '@medspread/contracts';
import { expect, type Page } from '@playwright/test';

const date = '2026-12-01';
const rules = {
  name: 'Example medication', strengthForm: '10 mg tablet', doseInstructions: '', requiredCount: 4, dailyMaximum: 4,
  minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
};
const names = ['Alex Example', 'Taylor Example', 'Sam Example', 'Robin Example', 'Jordan Example', 'Casey Example', 'Drew Example'];

/**
 * Opens Today on a fixed clinic afternoon with stubbed records: five patients have two late doses each.
 * `crowded` adds a patient with two outcome tags, a schedule link and a cause.
 */
export async function openBusyToday(page: Page, { crowded = false } = {}) {
  await expect(await page.request.post('/api/auth/login', { data: { username: 'test.doctor', password: 'test' } })).toBeOK();
  await page.clock.setFixedTime(new Date(date + 'T12:00:00Z'));
  const patients: Patient[] = names.map((name, i) => ({
    name, id: String(i), username: 'patient' + i, version: 1, archivedAt: null, medicationWindow: null,
  }));
  const summaries: PatientDaySummary[] = patients.map(({ id }, index) => ({
    patientId: id, day: {
      date, timezone: 'UTC', scheduleStatus: 'approved', needsRefresh: false, receivedAdministrations: [], scheduledCarryovers: [],
      obligations: (index < 5 ? ['08', '10', '14', '16'] : ['14', '16']).map((hour, i) => ({
        id: id + '-' + hour, ordinal: i + 1, status: 'pending', currentPlannedAt: date + 'T' + hour + ':00:00Z',
        medication: { rules },
      })),
    },
  }));
  if (crowded) {
    patients.push({ ...patients[0]!, id: '7', username: 'patient7', name: 'Morgan Crowded-Example' });
    summaries.push({ patientId: '7', day: {
      date, timezone: 'UTC', scheduleStatus: 'needs-review', needsRefresh: true, receivedAdministrations: [], scheduledCarryovers: [],
      scheduleCause: 'Example medication needs 6 h between doses. 1 dose can’t fit before 6:00 PM.',
      obligations: (['missed', 'refused'] as const).map((status, i) => ({
        id: '7-' + status, ordinal: i + 1, status, currentPlannedAt: date + 'T08:00:00Z', medication: { rules },
      })),
    } });
  }
  const clinic: ClinicSettings = { timezone: 'UTC', medicationWindow: { start: '08:00', end: '18:00' } };
  await page.route('/api/clinic-settings', (route) => route.fulfill({ json: clinic }));
  await page.route('/api/staff/requests', (route) => route.fulfill({ json: [] }));
  await page.route('/api/patients', (route) => route.fulfill({ json: patients }));
  await page.route('/api/patient-day-summaries?date=' + date, (route) => route.fulfill({ json: summaries }));
  await page.route('/api/patient-day-summaries?date=2026-11-30', (route) => route.fulfill({
    json: summaries.map((summary) => 'day' in summary ? { ...summary, day: { ...summary.day, date: '2026-11-30' } } : summary),
  }));
  await page.goto('/');
  const region = (name: string) => page.getByRole('region', { name });
  return { day: region('Clinic day'), attention: region('Needs attention'), upcoming: region('Coming up'), summaries };
}
