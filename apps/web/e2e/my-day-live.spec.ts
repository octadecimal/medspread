import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DayPlan } from '@medspread/contracts';
import { expect } from '@playwright/test';
import { test } from './patient-fixtures';

const key = () => ({ idempotencyKey: randomUUID() });
const write = (expectedVersion: number) => ({ ...key(), expectedVersion });
const eventsPath = '/api/me/day/events';

test('keeps the unscheduled label intact with large text on narrow screens', async ({ page, browser, baseURL, trackPatient }) => {
  assert(baseURL);
  await expect(await page.request.post('/api/auth/login', { data: { username: 'test.doctor', password: 'test' } })).toBeOK();
  const created = await page.request.post('/api/patients', { data: {
    ...key(), name: 'Example reader', password: 'test', medicationWindow: null,
  } });
  await expect(created).toBeOK();
  const { id, username } = await created.json();
  trackPatient(id);
  const patient = await browser.newPage({ baseURL });
  try {
    await expect(await patient.request.post('/api/auth/login', { data: { username, password: 'test' } })).toBeOK();
    await patient.addInitScript(() => localStorage.setItem('medspread:text-size', 'large'));
    await patient.route('**/api/me/day', route => route.fulfill({ json: {
      date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'unavailable', items: [
        { kind: 'medication', id: 'unscheduled', name: 'Recorded dose', status: 'given', scheduledAt: null,
          occurredAt: '2026-11-24T10:00:00Z', windowEndAt: null, strengthForm: '', doseInstructions: '' },
      ],
    } }));
    await patient.goto('/');
    const label = patient.getByRole('listitem', { name: 'Recorded dose' }).getByText('Unscheduled');
    await expect(label).toBeVisible();
    await patient.evaluate(() => document.fonts.ready);
    for (const width of [320, 390, 1440]) {
      await patient.setViewportSize({ width, height: 844 });
      expect(await label.evaluate(element => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return text.getClientRects().length;
      })).toBe(1);
      expect(await patient.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  } finally {
    await patient.close();
  }
});

test('updates a separate patient browser after staff commits and after a dropped connection', async ({ browser, page: staff, baseURL, trackPatient }) => {
  assert(baseURL);
  const unproxied = new URL(baseURL);
  let activeStream: ServerResponse | undefined;
  let pauseEvents: Promise<void> | undefined;
  async function forward(incoming: IncomingMessage, outgoing: ServerResponse) {
    const isStream = incoming.url === eventsPath;
    if (isStream) await pauseEvents;
    if (outgoing.destroyed) return;
    const upstream = request(new URL(incoming.url!, unproxied), { method: incoming.method, headers: incoming.headers }, (response) => {
      outgoing.writeHead(response.statusCode!, response.headers);
      if (isStream) {
        activeStream = outgoing;
        outgoing.flushHeaders();
      }
      response.pipe(outgoing);
    });
    outgoing.once('close', () => upstream.destroy());
    upstream.on('error', () => outgoing.destroy());
    incoming.pipe(upstream);
  }
  const proxy = createServer((incoming, outgoing) => {
    void forward(incoming, outgoing).catch(() => outgoing.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const patientContext = await browser.newContext({ baseURL: 'http://127.0.0.1:' + (proxy.address() as AddressInfo).port });
  const otherContext = await browser.newContext({ baseURL });
  let resumeEvents: (() => void) | undefined;
  try {
    const patient = await patientContext.newPage();
    const other = await otherContext.newPage();
    const signIn = async (client: typeof staff, username: string) => {
      const response = await client.request.post('/api/auth/login', { data: { username, password: 'test' } });
      expect(response.status()).toBe(200);
    };
    await signIn(staff, 'test.doctor');
    const post = async (path: string, data: object, status = 201) => {
      const response = await staff.request.post('/api' + path, { data });
      expect(response.status()).toBe(status);
      return response.json();
    };
    const settings = await staff.request.put('/api/clinic-settings', { data: {
      timezone: 'UTC', medicationWindow: { start: '08:00', end: '18:00' },
    } });
    expect(settings.status()).toBe(200);
    const date = new Date().toISOString().slice(0, 10);
    await patient.clock.setFixedTime(new Date(date + 'T09:30:00Z'));
    const first = await post('/patients', { password: 'test', ...key(), name: 'Live example patient', medicationWindow: null });
    trackPatient(first.id);
    const second = await post('/patients', { password: 'test', ...key(), name: 'Separate example patient', medicationWindow: null });
    trackPatient(second.id);
    const medication = await post('/medications', {
      name: 'Live example medication', strengthForm: '', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
      minIntervalMinutes: null, maxIntervalMinutes: null, fixedTimes: ['09:00'], allowedWindows: [], separations: [],
    });
    const patientDays = '/patients/' + first.id + '/days/' + date;
    const assigned = await staff.request.put('/api/patients/' + first.id + '/regimen/' + date, { data: { ...write(1), medicationId: medication.id } });
    expect(assigned.status()).toBe(200);
    const meeting = await post('/meetings', { name: 'Live example group', startTime: '16:00', durationMinutes: 30 });
    const joined = await staff.request.put('/api/patients/' + first.id + '/meetings/' + date, { data: { ...write(2), meetingId: meeting.id } });
    expect(joined.status()).toBe(200);
    const draft: DayPlan = await post(patientDays, key());
    const day = '/days/' + draft.id;
    const proposal = await post(day + '/schedule-preview', write(draft.version));

    await signIn(patient, first.username);
    await signIn(other, second.username);
    const streamResponse = (client: typeof staff) => client.waitForResponse((response) =>
      response.url().endsWith(eventsPath) && response.status() === 200);
    const connected = streamResponse(patient);
    const otherConnected = streamResponse(other);
    await Promise.all([patient.goto('/'), other.goto('/'), connected, otherConnected]);
    const notice = patient.getByRole('status').filter({ hasText: 'Schedule updated at' });
    // The day is made but not approved: its event shows and its medication times don't.
    const updating = patient.getByText('Staff are updating your medication times.');
    const nextEvent = patient.getByRole('region', { name: 'Next Event' });
    await expect(updating).toBeVisible();
    await expect(nextEvent).toContainText('Live example group');
    await expect(patient.getByRole('listitem', { name: 'Live example medication' })).toHaveCount(0);
    await expect(other.getByText('Your schedule is not available yet.')).toBeVisible();
    await expect(notice).toHaveCount(0);

    const approved: DayPlan = await post(day + '/schedule-apply', { ...write(draft.version), proposalId: proposal.id }, 200);
    const dose = patient.getByRole('listitem', { name: 'Live example medication' });
    const unrecorded = dose.getByText('Not recorded yet — check in with staff');
    await expect(dose.getByText('9:00 AM', { exact: true })).toBeVisible();
    await expect(dose).toHaveAccessibleDescription('Planned time · 9:00 AM Not recorded yet — check in with staff');
    await expect(unrecorded).toBeVisible();
    await expect(dose.getByText('Scheduled', { exact: true })).toHaveCount(0);
    await expect(patient.getByRole('region', { name: 'Next Medication' })).toHaveText(/No upcoming medication today/);
    await expect(dose.getByRole('button')).toHaveCount(0);
    await expect(notice).toBeVisible();

    // Hold new stream connections until staff commits, so the browser must catch up on open.
    pauseEvents = new Promise<void>((resolve) => { resumeEvents = resolve; });
    const reconnected = streamResponse(patient);
    activeStream!.destroy();
    const result = await post('/doses/' + approved.obligations[0]!.id + '/events', { ...write(approved.version), status: 'refused' });
    await expect(dose.getByText('9:00 AM', { exact: true })).toBeVisible();
    await expect(unrecorded).toBeVisible();
    resumeEvents!();
    await reconnected;
    await expect(dose.getByText('Refused')).toBeVisible();
    await expect(unrecorded).toHaveCount(0);
    await expect(notice).toBeVisible();

    const correction = await post('/events/' + result.event.id + '/corrections', { ...write(result.ownerDayVersion), status: 'missed' });
    await expect(dose.getByText('Missed')).toBeVisible();
    const replan = await post(day + '/schedule-preview', write(correction.ownerDayVersion));
    const replanned: DayPlan = await post(day + '/schedule-apply', {
      ...write(correction.ownerDayVersion), proposalId: replan.id,
    }, 200);
    await expect(patient.getByRole('region', { name: 'Next Medication' })).toBeVisible();
    const dayEdit = await staff.request.put('/api' + patientDays, { data: {
      ...write(replanned.version), kind: 'window', value: { start: '08:30', end: '18:00' },
    } });
    expect(dayEdit.status()).toBe(200);
    await expect(updating).toBeVisible();
    await expect(patient.getByRole('region', { name: 'Next Medication' })).toHaveCount(0);
    await expect(nextEvent).toContainText('Live example group');
    await expect(patient.getByRole('listitem', { name: 'Live example group' })).toContainText('4:00 PM');
    await expect(dose.getByText('Missed')).toBeVisible();
    await expect(other.getByRole('listitem', { name: 'Live example medication' })).toHaveCount(0);
    await patient.getByRole('button', { name: 'Sign out' }).click();
    await expect(patient.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  } finally {
    resumeEvents?.();
    await patientContext.close();
    await otherContext.close();
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  }
});
