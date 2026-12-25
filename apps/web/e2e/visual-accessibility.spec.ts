import { randomUUID } from 'node:crypto';
import { AxeBuilder } from '@axe-core/playwright';
import type { CareRequest, ClinicSettings, MyDay, Patient, PatientDaySummary } from '@medspread/contracts';
import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { test } from './patient-fixtures';

async function login(page: Page, username: string) {
  await expect(await page.request.post('/api/auth/login', { data: { username, password: 'test' } })).toBeOK();
}

// Fix the day and schedule reads per page so both scans exercise populated
// views regardless of the clinic clock or data created by other journeys.
const date = '2026-11-24';
const now = new Date(date + 'T09:00:00Z');
const medication = { name: 'Example medication', strengthForm: '10 mg tablet' };

async function checkAccessibility(page: Page) {
  await page.evaluate(async () => { await document.fonts.ready; });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.map(({ id, nodes }) => ({
    id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  }))).toEqual([]);
}

// Native select heights and line breaks depend on the OS. Check vertical
// placement separately in that form and snapshot its column geometry.
async function checkVisuals(name: string, regions: Record<string, Locator>, columnsOnly = false) {
  const lines = [columnsOnly ? 'x width (px)' : 'x y width height (px)'];
  for (const [label, region] of Object.entries(regions)) {
    await expect(region).toBeInViewport({ ratio: 1 });
    const appearance = await region.evaluate((element, columnsOnly) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const box = (columnsOnly ? [x, width] : [x, y, width, height]).map(Math.round).join(' ');
      return `${box} | ${style.fontSize} | ${style.color} on ${style.backgroundColor} | radius ${style.borderRadius}`;
    }, columnsOnly);
    lines.push(`${label}: ${appearance}`);
  }
  expect(lines.join('\n') + '\n').toMatchSnapshot(name + '.txt');
}

for (const [device, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(device, () => {
    const phone = device === 'phone';
    test.use({ viewport, hasTouch: phone, isMobile: phone });

    test('sign-in accessibility and appearance', async ({ page }) => {
      await page.goto('/');
      const account = page.getByRole('combobox', { name: 'Account' });
      await account.selectOption('test.doctor');
      const submit = page.getByRole('button', { name: 'Sign in' });
      await expect(submit).toBeEnabled();
      await checkAccessibility(page);
      const staff = page.getByRole('button', { name: 'Login as Demo Staff', exact: true });
      const patient = page.getByRole('button', { name: 'Login as Demo Patient', exact: true });
      await expect(staff).toHaveAccessibleDescription('Run the clinic’s day');
      await expect(patient).toHaveAccessibleDescription('See your own day');
      await expect(page.locator('.demo-signin-actions')).toMatchAriaSnapshot(`
        - /children: equal
        - button "Login as Demo Staff"
        - button "Login as Demo Patient"
      `);
      const banner = page.getByRole('banner');
      const spread = banner.locator('[role="img"]');
      await expect(spread).toBeVisible({ visible: !phone });
      await expect(banner.getByText('Every dose, in its place.')).toBeVisible({ visible: !phone });
      await checkVisuals('sign-in-' + device, {
        banner, ...(!phone ? { spread } : {}),
        heading: page.getByRole('heading', { name: 'Sign in' }),
        account, submit, staff, patient,
      }, true);
      const input = (await account.boundingBox())!;
      const button = (await submit.boundingBox())!;
      const first = (await staff.boundingBox())!;
      const second = (await patient.boundingBox())!;
      expect(button.y).toBeGreaterThan(input.y + input.height);
      expect(first.y).toBeGreaterThan(button.y + button.height);
      expect(second.y).toBe(first.y);
      expect(second.x).toBeGreaterThan(first.x + first.width);
      expect(second.height).toBe(first.height);
    });

    test('demo description activates the corresponding sign-in tile', async ({ page }) => {
      await page.goto('/');
      const name = phone ? 'Login as Demo Patient' : 'Login as Demo Staff';
      const tile = page.getByRole('button', { name });
      const description = page.getByText(phone ? 'See your own day' : 'Run the clinic’s day');
      await expect(page.getByText(name)).toBeVisible();
      await expect(description).toBeVisible();
      await page.evaluate(async () => { await document.fonts.ready; });
      const box = (await description.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      let capture!: (route: Route) => void;
      const loginRequest = new Promise<Route>((resolve) => { capture = resolve; });
      await page.route('/api/auth/login', capture);
      if (phone) await page.touchscreen.tap(x, y);
      else {
        await page.getByRole('button', { name: 'Sign in' }).focus();
        await page.keyboard.press('Tab');
        await expect(tile).toBeFocused();
        await expect(tile).toHaveCSS('outline-style', 'solid');
        await page.mouse.click(x, y);
      }
      await expect(tile).toBeDisabled();
      const route = await loginRequest;
      expect(route.request().postDataJSON()).toMatchObject({ username: phone ? 'demo.patient' : 'demo' });
      await route.fulfill({ status: 401, json: { message: 'Invalid credentials.' } });
      await expect(tile).toBeEnabled();
    });

    test('patient My Day with medication and event', async ({ page, trackPatient }) => {
      await login(page, 'test.doctor');
      const response = await page.request.post('/api/patients', {
        data: { name: 'Example ' + device, password: 'test', medicationWindow: null, idempotencyKey: randomUUID() },
      });
      await expect(response).toBeOK();
      const patient: Patient = await response.json();
      trackPatient(patient.id);
      const day: MyDay = {
        date, timezone: 'UTC', scheduleStatus: 'approved', items: [
          { ...medication, id: 'dose', kind: 'medication', status: 'pending', doseInstructions: 'With food',
            scheduledAt: date + 'T10:00:00Z', occurredAt: null, windowEndAt: null },
          { id: 'meeting', kind: 'meeting', name: 'Care team meeting', scheduledAt: date + 'T11:00:00Z', durationMinutes: 30 },
        ],
      };
      await page.clock.setFixedTime(now);
      await page.route('/api/me/day', (route) => route.fulfill({ json: day }));
      try {
        await login(page, patient.username);
        await page.goto('/');
        const schedule = page.getByRole('region', { name: 'Today’s schedule' });
        await expect(schedule.getByRole('listitem')).toHaveCount(3);
        await expect(schedule.getByRole('listitem').first()).toHaveText('Now · 9:00 AM');
        await expect(schedule.getByRole('listitem', { name: medication.name, exact: true })).toContainText('10:00 AM');
        await expect(schedule.getByRole('listitem', { name: 'Care team meeting', exact: true })).toContainText('11:00 AM');
        const dose = page.getByRole('region', { name: 'Next Medication' });
        const event = page.getByRole('region', { name: 'Next Event' });
        await expect(dose).toContainText(medication.name);
        await expect(event).toContainText('Care team meeting');
        await checkAccessibility(page);
        const doseBox = (await dose.boundingBox())!;
        const eventBox = (await event.boundingBox())!;
        const gap = eventBox.y - (doseBox.y + doseBox.height);
        expect(gap).toBeGreaterThan(0);
        expect(gap).toBeLessThanOrEqual(24);
        expect((await schedule.boundingBox())!.y).toBeGreaterThan(eventBox.y + eventBox.height);
        // Allow small gutter changes but keep both cards in one centered column.
        expect(Math.abs(doseBox.width - (phone ? 354 : 720))).toBeLessThanOrEqual(12);
        expect(Math.abs(doseBox.x + doseBox.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
        expect(Math.abs(eventBox.x - doseBox.x)).toBeLessThanOrEqual(2);
        expect(Math.abs(eventBox.width - doseBox.width)).toBeLessThanOrEqual(2);
        day.scheduleStatus = 'unavailable';
        day.unavailableReason = 'staff-updating';
        day.items = [
          { ...medication, id: 'dose', kind: 'medication', status: 'delayed', doseInstructions: 'With food',
            scheduledAt: null, occurredAt: null, windowEndAt: null },
          day.items[1]!,
        ];
        await page.getByRole('button', { name: 'Refresh' }).click();
        await expect(page.getByText('Staff are updating your medication times.')).toBeVisible();
        await expect(event).toContainText('Care team meeting');
        await checkAccessibility(page);
      } finally {
        await login(page, 'test.doctor'); // The fixture archives the patient as staff.
      }
    });

    test('staff Today with attention and upcoming doses', async ({ page }) => {
      await login(page, 'test.doctor');
      await page.clock.setFixedTime(now);
      const patients: Patient[] = ['Alex Example', 'Taylor Example', 'Sam Example'].map((name, i) => ({
        name, id: String(i), username: 'patient' + i, version: 1, archivedAt: null, medicationWindow: null,
      }));
      const summaries: PatientDaySummary[] = patients.map(({ id }) => ({
        patientId: id, day: {
          date, timezone: 'UTC', scheduleStatus: 'approved', needsRefresh: false,
          receivedAdministrations: [], scheduledCarryovers: [],
          obligations: ['08', '10', '14'].map((hour, i) => ({
            id: id + '-' + hour, ordinal: i + 1, status: 'pending', currentPlannedAt: date + 'T' + hour + ':00:00Z',
            medication: { rules: medication },
          })),
        },
      }));
      const clinic: ClinicSettings = { timezone: 'UTC', medicationWindow: { start: '08:00', end: '18:00' } };
      const request: CareRequest = {
        id: 'request', patientName: 'Alex Example', createdAt: date + 'T08:30:00Z', status: 'sent',
        recipient: { id: 'doctor', name: 'Test Doctor', jobTitle: 'Doctor' }, message: 'Can we review my schedule?',
      };
      await page.route('/api/clinic-settings', (route) => route.fulfill({ json: clinic }));
      await page.route('/api/staff/requests', (route) => route.fulfill({ json: [request] }));
      await page.route('/api/patients', (route) => route.fulfill({ json: patients }));
      await page.route('/api/patient-day-summaries?date=' + date, (route) => route.fulfill({ json: summaries }));
      const yesterday = new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
      await page.route('/api/patient-day-summaries?date=' + yesterday, (route) => route.fulfill({
        json: summaries.map((summary) => 'day' in summary ? { ...summary, day: { ...summary.day, date: yesterday } } : summary),
      }));
      await page.goto('/');
      const day = page.getByRole('region', { name: 'Clinic day' });
      const attention = page.getByRole('region', { name: 'Needs attention' });
      const upcoming = page.getByRole('region', { name: 'Coming up' });
      if (phone) await day.getByRole('button', { name: 'Show day chart' }).click();
      await expect(day.getByRole('img')).toHaveAccessibleName(/9 timed doses, 3 past planned time, 6 pending/);
      await expect(day).toContainText('10:00 AM next round · 3 doses');
      await expect(attention.getByRole('link')).toHaveCount(3);
      await expect(attention.getByRole('button', { name: /^Record/ })).toHaveCount(3);
      for (const { id, name } of patients) {
        const schedule = `/patients/${id}/schedule?date=${date}`;
        await expect(attention.getByRole('link', { name, exact: true })).toHaveAttribute('href', schedule);
        await expect(attention.getByRole('button', {
          name: `Record · ${name} · ${medication.name} · Dose 1 · 8:00 AM`, exact: true,
        })).toBeVisible();
      }
      // Phones show only the next round.
      await expect(upcoming.getByRole('listitem')).toHaveCount(phone ? 3 : 6);
      await expect(page.getByRole('link', { name: 'Open yesterday’s rounds' })).toBeVisible();
      await expect(page.getByText(request.message)).toBeVisible();
      await checkAccessibility(page);
      await expect(page.getByRole('link', { name: 'Medication rounds' })).toBeInViewport({ ratio: 1 });
    });

    test('medication rounds with finished rounds and doses folded', async ({ page }) => {
      await login(page, 'test.doctor');
      await page.clock.setFixedTime(now);
      const patients: Patient[] = ['Alex Example', 'Taylor Example'].map((name, i) => ({
        name, id: String(i), username: 'patient' + i, version: 1, archivedAt: null, medicationWindow: null,
      }));
      const summaries: PatientDaySummary[] = patients.map(({ id }, patient) => ({
        patientId: id, day: {
          date, timezone: 'UTC', scheduleStatus: 'approved', needsRefresh: false,
          receivedAdministrations: [], scheduledCarryovers: [],
          obligations: ['07', '08', '14'].map((hour, i) => ({
            id: id + '-' + hour, ordinal: i + 1, currentPlannedAt: date + 'T' + hour + ':00:00Z',
            status: hour === '07' || (hour === '08' && !patient) ? 'given' : 'pending', medication: { rules: medication },
          })),
        },
      }));
      const clinic: ClinicSettings = { timezone: 'UTC', medicationWindow: { start: '07:00', end: '18:00' } };
      await page.route('/api/clinic-settings', (route) => route.fulfill({ json: clinic }));
      await page.route('/api/patients', (route) => route.fulfill({ json: patients }));
      await page.route('/api/patient-day-summaries?date=' + date, (route) => route.fulfill({ json: summaries }));
      await page.goto('/staff/rounds?date=' + date);
      const finished = page.locator('summary').filter({ hasText: 'Finished rounds' });
      const done = page.locator('summary').filter({ hasText: '1 finished dose' });
      await expect(done).toBeVisible();
      await checkAccessibility(page);
      await finished.press('Enter');
      await done.press('Enter');
      await expect(page.getByRole('heading', { name: '7:00 AM' })).toBeVisible();
      await checkAccessibility(page);
    });

    test('staff Patients list accessibility', async ({ page }) => {
      await login(page, 'test.doctor');
      await page.clock.setFixedTime(now);
      const patients: Patient[] = ['Alex Example', 'Taylor Example', 'Sam Archived'].map((name, i) => ({
        name, id: String(i), username: name.toLowerCase().replace(' ', '.'), version: 1,
        archivedAt: i === 2 ? date + 'T00:00:00Z' : null, medicationWindow: null,
      }));
      const summaries: PatientDaySummary[] = [
        { patientId: '0', day: {
          date, timezone: 'UTC', scheduleStatus: 'approved', needsRefresh: false,
          receivedAdministrations: [], scheduledCarryovers: [],
          obligations: ['08', '14'].map((hour, i) => ({
            id: 'dose-' + hour, ordinal: i + 1, status: 'pending', currentPlannedAt: date + 'T' + hour + ':00:00Z',
            medication: { rules: medication },
          })),
        } },
        { patientId: '1', issue: 'No schedule yet' },
      ];
      await page.route('/api/clinic-settings', (route) => route.fulfill({
        json: { timezone: 'UTC', medicationWindow: { start: '08:00', end: '18:00' } } satisfies ClinicSettings,
      }));
      await page.route('/api/patients', (route) => route.fulfill({ json: patients }));
      await page.route('/api/patient-day-summaries?date=' + date, (route) => route.fulfill({ json: summaries }));
      await page.goto('/patients');
      const active = page.getByRole('list', { name: 'Active patients' });
      await expect(active.getByRole('link', { name: /^Alex Example 0 of 2 given 1 past planned time/ })).toBeVisible();
      await checkAccessibility(page);
      await page.getByRole('searchbox', { name: 'Find a patient' }).fill('.ar');
      await expect(page.getByRole('link', { name: /^Sam Archived sam\.archived Archived/ })).toBeVisible();
      await checkAccessibility(page);
    });

    test('staff More accessibility and appearance', async ({ page }) => {
      await login(page, 'test.doctor');
      await page.goto('/staff/more');
      const main = page.getByRole('main');
      const heading = main.getByRole('heading', { name: 'More' });
      await expect(heading).toBeVisible();
      await checkAccessibility(page);
      await checkVisuals('staff-more-' + device, {
        heading,
        medications: main.getByRole('link', { name: 'Medications' }),
        events: main.getByRole('link', { name: 'Events' }),
        settings: main.getByRole('link', { name: 'Settings' }),
        ...(phone ? { navigation: page.getByRole('navigation', { name: 'Staff navigation' }) } : {}),
      });
    });
  });
}
