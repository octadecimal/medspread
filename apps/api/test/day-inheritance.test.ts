import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MedicationInput } from '@medspread/contracts';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MeetingWeekdays1795564800017 } from '../src/database/migrations/MeetingWeekdays';
import { DaysService } from '../src/days/days.service';
import { createApp } from '../src/main';
import { rollBackTo } from './roll-back-to';
import { staffSession } from './staff-session';

const settings = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const medicationInput: MedicationInput = {
  name: 'Example A', strengthForm: 'Test form', doseInstructions: 'Example directions', requiredCount: 2,
  dailyMaximum: 4, allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null,
  separations: [],
};
const meeting = { name: 'Check-in', startTime: '09:17', durationMinutes: 26 };
const patientWindow = { start: '09:00', end: '18:30' };
const first = '2026-11-24';
const later = '2026-12-03';
const key = () => ({ idempotencyKey: randomUUID() });
const write = (expectedVersion: number) => ({ ...key(), expectedVersion });

let folder: string;
let app: Awaited<ReturnType<typeof createApp>>;
let api: Awaited<ReturnType<typeof staffSession>>;

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  folder = await mkdtemp(join(tmpdir(), 'medspread-days-'));
  app = await createApp(join(folder, 'days.sqlite'));
  await app.init();
  api = await staffSession(app);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await app.close();
  await rm(folder, { recursive: true, force: true });
});

async function setup() {
  await api.put('/api/clinic-settings').send(settings).expect(200);
  const medication = (await api.post('/api/medications').send(medicationInput).expect(201)).body;
  const extra = (await api.post('/api/medications').send({ ...medicationInput, name: 'Example B' }).expect(201)).body;
  const catalogMeeting = (await api.post('/api/meetings').send(meeting).expect(201)).body;
  const patient = (await api.post('/api/patients').send({ password: 'test', ...key(), name: 'Example patient', medicationWindow: patientWindow })
    .expect(201)).body;
  const path = '/api/patients/' + patient.id;
  await api.put(path + '/regimen/' + first).send({
    ...write(1), medicationId: medication.id, regimenStartAt: '2026-11-24T16:00:00Z',
  }).expect(200);
  await api.put(path + '/meetings/' + first).send({ ...write(2), meetingId: catalogMeeting.id }).expect(200);
  return { path, medication, extra, catalogMeeting, days: path + '/days/' };
}

async function createDay(path: string) {
  return (await api.post(path).send(key()).expect(201)).body;
}

async function change(path: string, version: number, edit: { scope?: 'future' | 'today'; kind: string } & Record<string, unknown>) {
  const expectedPatientVersion = edit.scope === 'future' ? (await api.get(path).expect(200)).body.patientVersion : undefined;
  return (await api.put(path).send({ ...write(version), ...edit, expectedPatientVersion }).expect(200)).body;
}

it('returns compact summaries for the active patients on a valid date', async () => {
  const { days, path, catalogMeeting } = await setup();
  const day = await createDay(days + first);
  const { body: missing } = await api.post('/api/patients').send({
    password: 'test', ...key(), name: 'Missing day', medicationWindow: null,
  }).expect(201);
  const { body: archived } = await api.post('/api/patients').send({
    password: 'test', ...key(), name: 'Archived patient', medicationWindow: null,
  }).expect(201);
  await api.post('/api/patients/' + archived.id + '/archive').send(write(archived.version)).expect(200);
  await api.put(path + '/meetings/' + first).send({
    ...write(day.patientVersion), meetingId: catalogMeeting.id, value: { ...meeting, startTime: '10:30' },
  }).expect(200);

  const url = '/api/patient-day-summaries?date=' + first;
  const { body } = await api.get(url).expect(200);
  const expected = {
    patientId: day.patientId,
    day: {
      date: first, timezone: settings.timezone, scheduleStatus: 'draft', needsRefresh: true,
      obligations: day.obligations.map(({ id, ordinal }: { id: string; ordinal: number }) => ({
        id, ordinal, status: 'pending', currentPlannedAt: null,
        medication: { rules: { name: 'Example A', strengthForm: 'Test form' } },
      })),
      scheduledCarryovers: [], receivedAdministrations: [],
    },
  };
  expect(body).toHaveLength(2);
  expect(body).toContainEqual(expected);
  expect(body).toContainEqual({ patientId: missing.id, issue: 'No schedule yet' });
  await api.get(url + '&patientId=' + day.patientId).expect(200, [expected]);
  await api.get(url + '&patientId=' + archived.id).expect(200, []);
  await api.get('/api/patient-day-summaries?date=2026-02-29').expect(400);
});

it.each([
  { column: 'dose medication', sql: 'UPDATE dose_obligation SET medication = ? WHERE id = ?' },
  { column: 'day window', sql: 'UPDATE day_plan SET medication_window = ? WHERE id = ?' },
])('reports an unreadable $column without losing the other patient summaries', async ({ column, sql }) => {
  const { days } = await setup();
  const day = await createDay(days + first);
  const { body: other } = await api.post('/api/patients').send({
    password: 'test', ...key(), name: 'Other patient', medicationWindow: null,
  }).expect(201);
  await createDay('/api/patients/' + other.id + '/days/' + first);
  await app.get(DataSource).query(sql, ['{', column === 'dose medication' ? day.obligations[0].id : day.id]);
  const { body } = await api.get('/api/patient-day-summaries?date=' + first).expect(200);
  expect(body).toHaveLength(2);
  expect(body).toContainEqual({ patientId: day.patientId, issue: 'Schedule unavailable' });
  expect(body).toContainEqual({
    patientId: other.id,
    day: { date: first, timezone: settings.timezone, scheduleStatus: 'draft', needsRefresh: false,
      obligations: [], scheduledCarryovers: [], receivedAdministrations: [] },
  });
});

it('isolates malformed patient defaults and still distinguishes a missing day', async () => {
  const { days } = await setup();
  const day = await createDay(days + first);
  const addPatient = async (name: string) => (await api.post('/api/patients').send({
    password: 'test', ...key(), name, medicationWindow: null,
  }).expect(201)).body;
  const healthy = await addPatient('Healthy plan');
  const missing = await addPatient('Missing plan');
  await createDay('/api/patients/' + healthy.id + '/days/' + first);
  await app.get(DataSource).query('UPDATE patient SET medication_window = ? WHERE id IN (?, ?)', ['{', day.patientId, missing.id]);

  const { body } = await api.get('/api/patient-day-summaries?date=' + first).expect(200);
  expect(body).toHaveLength(3);
  expect(body).toContainEqual({ patientId: day.patientId, issue: 'Schedule unavailable' });
  expect(body).toContainEqual({ patientId: missing.id, issue: 'No schedule yet' });
  expect(body).toContainEqual({
    patientId: healthy.id,
    day: { date: first, timezone: settings.timezone, scheduleStatus: 'draft', needsRefresh: false,
      obligations: [], scheduledCarryovers: [], receivedAdministrations: [] },
  });
});

it('keeps missing reads inert and creates first and skipped days from independent patient snapshots', async () => {
  const { days, medication, catalogMeeting } = await setup();
  await api.get(days + first).expect(404);
  await api.get(days + '2026-02-29').expect(400);
  await api.get(days + '2028-02-29').expect(404);
  expect(await app.get(DataSource).query('SELECT count(*) AS total FROM day_plan')).toEqual([{ total: 0 }]);
  await api.put('/api/medications/' + medication.id).send({ ...medicationInput, name: 'Catalog rename', requiredCount: 3 }).expect(200);
  await api.put('/api/meetings/' + catalogMeeting.id).send({ ...meeting, startTime: '11:00' }).expect(200);
  const day = await createDay(days + first);
  const skipped = await createDay(days + later);
  expect(day).toMatchObject({
    version: 1, timezone: settings.timezone, medicationWindow: patientWindow, windowSource: 'patient',
    medications: [{ medicationId: medication.id, rules: medicationInput, source: 'patient', regimenStartAt: '2026-11-24T16:00:00.000Z' }],
    meetings: [{ meetingId: catalogMeeting.id, rules: meeting, source: 'patient' }],
  });
  expect(day.obligations).toHaveLength(2);
  expect(day.obligations[0]).toMatchObject({ status: 'pending', originalScheduledAt: null, currentPlannedAt: null });
  expect(skipped.medications[0].rules).toEqual(medicationInput);
  expect(skipped.obligations.map(({ id }: { id: string }) => id)).not.toContain(day.obligations[0].id);
  await api.get('/api/days/' + day.id).expect(200, day);
  await api.get('/api/days/not-a-uuid').expect(400);
});

it('expires temporary additions, edits and removals across skipped days', async () => {
  const { days, medication, extra, catalogMeeting } = await setup();
  const url = days + first;
  let day = await createDay(url);
  day = await change(url, day.version, { kind: 'medication', medicationId: extra.id });
  day = await change(url, day.version, { kind: 'medication', medicationId: medication.id, value: { ...medicationInput, name: 'Temporary name' } });
  day = await change(url, day.version, { kind: 'meeting', meetingId: catalogMeeting.id, value: null });
  day = await change(url, day.version, { kind: 'window', value: { start: '10:00', end: '16:00' } });
  expect(day.windowSource).toBe('day');
  expect(day.medications).toContainEqual(expect.objectContaining({ medicationId: extra.id, source: 'day' }));
  expect(day.medications).toContainEqual(expect.objectContaining({ rules: { ...medicationInput, name: 'Temporary name' } }));
  day = await change(url, day.version, { kind: 'medication', medicationId: medication.id, value: null });
  expect(day.medications.map(({ medicationId }: { medicationId: string }) => medicationId)).toEqual([extra.id]);
  expect(day.obligations.filter(({ status }: { status: string }) => status === 'cancelled')).toEqual([
    expect.objectContaining({ cancellationReason: expect.any(String) }), expect.objectContaining({ cancellationReason: expect.any(String) }),
  ]);
  const skipped = await createDay(days + later);
  expect(skipped).toMatchObject({ medicationWindow: patientWindow, medications: [{ rules: medicationInput }], meetings: [{ rules: meeting }] });
});

it('refreshes only untouched precreated day settings and applies ongoing changes from the selected date', async () => {
  const { days, medication, extra, catalogMeeting } = await setup();
  const futureUrl = days + later;
  let future = await createDay(futureUrl);
  const override = { ...medicationInput, name: 'Future day edit' };
  future = await change(futureUrl, future.version, { kind: 'medication', medicationId: medication.id, value: override });
  await change(futureUrl, future.version, { kind: 'meeting', meetingId: catalogMeeting.id, value: null });
  const url = days + first;
  let day = await createDay(url);
  const changed = { ...medicationInput, strengthForm: 'New form', doseInstructions: 'New directions', requiredCount: 3,
    dailyMaximum: 5, allowedWindows: [{ start: '10:00', end: '16:00' }], fixedTimes: ['11:00'],
    minIntervalMinutes: 30, maxIntervalMinutes: 300, separations: [{ medicationId: extra.id, minimumMinutes: 15 }] };
  day = await change(url, day.version, { kind: 'medication', scope: 'future', medicationId: medication.id, value: changed });
  day = await change(url, day.version, { kind: 'medication', scope: 'future', medicationId: extra.id });
  day = await change(url, day.version, { kind: 'meeting', scope: 'future', meetingId: catalogMeeting.id, value: { ...meeting, startTime: '14:00' } });
  const window = { start: '10:00', end: '17:00' };
  day = await change(url, day.version, { kind: 'window', scope: 'future', value: window });
  const before = (await api.get(futureUrl).expect(200)).body;
  expect(before).toMatchObject({ needsRefresh: true, medicationWindow: patientWindow, medications: [{ rules: override }], meetings: [] });
  await api.put(futureUrl).send({ ...write(before.version), kind: 'refresh', baselineToken: '0'.repeat(64) })
    .expect(409).expect(({ body }) => expect(body.code).toBe('baseline-changed'));
  const refreshed = await change(futureUrl, before.version, { kind: 'refresh', baselineToken: before.refreshReview.token });
  expect(refreshed).toMatchObject({ needsRefresh: false, medicationWindow: window, medications: expect.arrayContaining([
    expect.objectContaining({ rules: override, source: 'day' }), expect.objectContaining({ medicationId: extra.id, source: 'patient' }),
  ]), meetings: [] });
  expect(refreshed.obligations.map(({ id }: { id: string }) => id)).toEqual(expect.arrayContaining(
    future.obligations.map(({ id }: { id: string }) => id),
  ));
  const skipped = await createDay(days + '2026-11-27');
  expect(skipped).toMatchObject({ medicationWindow: window, medications: expect.arrayContaining([
    expect.objectContaining({ rules: changed }),
  ]), meetings: [{ rules: { ...meeting, startTime: '14:00' } }] });
  await change(url, day.version, { kind: 'medication', scope: 'future', medicationId: extra.id, value: null });
  expect((await createDay(days + '2026-12-04')).medications).toHaveLength(1);
  expect((await createDay(days + '2026-11-23')).medications).toEqual([]);
});

it('serializes simultaneous SQLite requests, replays original results and rejects stale or mismatched writes', async () => {
  const { days, medication } = await setup();
  const url = days + first;
  const creation = key();
  const [day, duplicate, otherKey] = await Promise.all([
    api.post(url).send(creation).expect(201), api.post(url).send(creation).expect(201), api.post(url).send(key()).expect(201),
  ]);
  expect(day.body).toEqual(duplicate.body);
  expect(day.body).toEqual(otherKey.body);
  expect(await app.get(DataSource).query('SELECT count(*) AS total FROM day_plan')).toEqual([{ total: 1 }]);
  expect(await app.get(DataSource).query('SELECT count(*) AS total FROM dose_obligation')).toEqual([{ total: 2 }]);
  await api.post(days + later).send(creation).expect(409);

  const edit = { ...write(1), kind: 'medication', medicationId: medication.id, value: { ...medicationInput, requiredCount: 3 } };
  const alternative = { ...edit, ...key(), value: { ...medicationInput, requiredCount: 4 } };
  const [firstEdit, secondEdit] = await Promise.all([api.put(url).send(edit), api.put(url).send(alternative)]);
  expect([firstEdit.status, secondEdit.status].sort()).toEqual([200, 409]);
  const firstWon = firstEdit.status === 200;
  expect((firstWon ? secondEdit : firstEdit).body.currentVersion).toBe(2);
  const successful = firstWon ? edit : alternative;
  await change(url, 2, { kind: 'window', value: patientWindow });
  await api.put(url).send(successful).expect(200, (firstWon ? firstEdit : secondEdit).body);
  await api.put(url).send({ ...successful, value: medicationInput }).expect(409);
  await api.post(url).send(creation).expect(201, day.body);
  expect((await api.get(url).expect(200)).body.version).toBe(3);
});

it('keeps surviving IDs through count changes and requires confirmation for a pinned cancellation', async () => {
  const { days, medication } = await setup();
  const url = days + first;
  const day = await createDay(url);
  const [firstDose, secondDose] = day.obligations;
  const db = app.get(DataSource);
  await db.query('UPDATE dose_obligation SET pinned_at = ?', ['2026-11-24T17:00:00.000Z']);
  const increased = await change(url, 1, { kind: 'medication', medicationId: medication.id, value: { ...medicationInput, requiredCount: 3 } });
  expect(increased.obligations.map(({ id }: { id: string }) => id).slice(0, 2)).toEqual([firstDose.id, secondDose.id]);
  const reduced = await change(url, 2, { kind: 'medication', medicationId: medication.id, value: medicationInput });
  expect(reduced.obligations[2]).toMatchObject({ id: increased.obligations[2].id, status: 'cancelled' });
  const reduction = { ...write(3), kind: 'medication', medicationId: medication.id, value: { ...medicationInput, requiredCount: 1 } };
  await api.put(url).send(reduction).expect(409);
  const confirmed = (await api.put(url).send({ ...reduction, confirmPinnedCancellation: true }).expect(200)).body;
  expect(confirmed.obligations).toMatchObject([
    { id: firstDose.id, status: 'pending' }, { id: secondDose.id, status: 'cancelled', cancellationReason: expect.any(String) },
    { id: increased.obligations[2].id, status: 'cancelled' },
  ]);
  expect(confirmed.obligations.every(({ originalScheduledAt }: { originalScheduledAt: string | null }) => originalScheduledAt === null)).toBe(true);
});

it('validates overrides and rejects new archived assignments while preserving patient history', async () => {
  const { path, days, medication, extra, catalogMeeting } = await setup();
  const url = days + first;
  const day = await createDay(url);
  const invalid = await api.put(url).send({ ...write(1), kind: 'medication', medicationId: medication.id,
    value: { ...medicationInput, requiredCount: 8 } }).expect(400);
  expect(invalid.body.errors[0].field).toBe('value.requiredCount');
  await api.delete('/api/medications/' + extra.id).expect(204);
  await api.delete('/api/meetings/' + catalogMeeting.id).expect(204);
  await api.put(url).send({ ...write(1), kind: 'medication', medicationId: extra.id }).expect(400);
  await api.put(path + '/meetings/' + later).send({ ...write(3), meetingId: catalogMeeting.id,
    value: null }).expect(200);
  expect((await api.put(path + '/meetings/2026-12-04').send({ ...write(4), meetingId: catalogMeeting.id }).expect(400)).body.errors)
    .toContainEqual({ field: 'meetingId', message: 'Choose an active event.' });
  await api.put(path).send({ ...write(4), name: 'Revised patient', medicationWindow: null }).expect(200);
  expect(await createDay(days + later)).toMatchObject({ medicationWindow: settings.medicationWindow, windowSource: 'clinic' });
  await api.post(path + '/archive').send(write(5)).expect(200);
  await api.post(days + '2026-12-04').send(key()).expect(409);
  await api.get('/api/days/' + day.id).expect(200);
  expect((await api.get(path).expect(200)).body).toMatchObject({ name: 'Revised patient', archivedAt: expect.any(String) });
});

it('initializes defaults when reopening a database without a clinic settings row', async () => {
  const patient = (await api.post('/api/patients').send({ password: 'test', ...key(), name: 'Example patient', medicationWindow: null }).expect(201)).body;
  await app.get(DataSource).query('DELETE FROM clinic_settings');
  await app.close();
  app = await createApp(join(folder, 'days.sqlite'));
  await app.init();
  api = await staffSession(app);
  expect(await createDay('/api/patients/' + patient.id + '/days/' + first)).toMatchObject({
    timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' }, windowSource: 'clinic',
  });
});

it('isolates a concurrent write and read from a rolled-back SQLite transaction', async () => {
  const { path, days, medication } = await setup();
  const initial = await createDay(days + first);
  const patientId = path.split('/').at(-1)!;
  const service = app.get(DaysService);
  const db = app.get(DataSource);
  const committing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let firstCommit = true;
  db.subscribers.push({
    async beforeTransactionCommit() {
      if (!firstCommit) return;
      firstCommit = false;
      committing.resolve();
      await release.promise;
      throw new Error('Test-induced rollback');
    },
  });

  const failedEdit = { ...write(1), kind: 'medication' as const, scope: 'future' as const, expectedPatientVersion: 3,
    medicationId: medication.id, value: { ...medicationInput, requiredCount: 3 } };
  const rolledBack = expect(service.update(patientId, first, failedEdit)).rejects.toThrow('Test-induced rollback');
  await committing.promise;

  const concurrentRead = service.get({ id: initial.id });
  const temporaryWindow = { start: '10:00', end: '16:00' };
  const concurrentWrite = service.update(patientId, first, { ...write(1), kind: 'window', value: temporaryWindow });
  try {
    // These operations enter the service while the first real transaction is still open.
    const verifyRead = expect(concurrentRead).resolves.toEqual(initial);
    const verifyWrite = expect(concurrentWrite).resolves.toMatchObject({
      version: 2, medicationWindow: temporaryWindow, medications: [{ rules: medicationInput }],
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.resolve();
    await Promise.all([rolledBack, verifyRead, verifyWrite]);
  } finally {
    release.resolve();
  }
  const patient = (await api.get(path).expect(200)).body;
  expect(patient.version).toBe(3);
  expect((await createDay(days + later)).medications[0].rules).toEqual(medicationInput);
  const retried = (await api.put(days + first).send({ ...failedEdit, expectedVersion: 2 }).expect(200)).body;
  expect(retried.obligations).toHaveLength(3);
});

it('rejects a stale ongoing edit even when the day version has not changed', async () => {
  const { path, days, medication } = await setup();
  const url = days + first;
  const day = await createDay(url);
  const newer = { ...medicationInput, name: 'New ongoing rules' };
  await api.put(path + '/regimen/' + first).send({ ...write(3), medicationId: medication.id, value: newer }).expect(200);

  await api.put(url).send({
    ...write(day.version), kind: 'medication', scope: 'future', expectedPatientVersion: 3,
    medicationId: medication.id, value: { ...medicationInput, name: 'Stale ongoing rules' },
  }).expect(409).expect(({ body }) => {
    expect(body).toMatchObject({ currentVersion: 1, currentPatientVersion: 4 });
  });

  expect((await api.get(url).expect(200)).body).toMatchObject({ version: 1, patientVersion: 4, needsRefresh: true });
  expect((await createDay(days + later)).medications[0].rules).toEqual(newer);
});

it('preserves resolved obligation snapshots, original times and receipts when reopening SQLite', async () => {
  const { days, medication } = await setup();
  const url = days + first;
  const creation = key();
  const created = (await api.post(url).send(creation).expect(201)).body;
  const scheduledAt = '2026-11-24T17:00:00.000Z';
  await app.get(DataSource).query(
    'UPDATE dose_obligation SET status = ?, original_scheduled_at = ?, current_planned_at = ? WHERE day_medication_id = ?',
    ['given', scheduledAt, scheduledAt, created.medications[0].id],
  );
  await api.put(url).send({ ...write(1), kind: 'medication', medicationId: medication.id,
    value: { ...medicationInput, requiredCount: 1 } }).expect(409);
  const { scheduleTimingChanged, ...removed } = await change(url, 1, { kind: 'medication', medicationId: medication.id, value: null });
  expect(scheduleTimingChanged).toBe(true);
  expect(removed.medications).toEqual([]);
  expect(removed.obligations).toEqual(created.obligations.map((dose: object) => ({
    ...dose, status: 'given', originalScheduledAt: scheduledAt, currentPlannedAt: scheduledAt,
  })));
  await app.close();
  app = await createApp(join(folder, 'days.sqlite'));
  await app.init();
  api = await staffSession(app);
  await api.get(url).expect(200, removed);
  await api.post(url).send(creation).expect(201, created);
});

it('inherits weekday meetings only on matching dates and keeps explicit weekend overrides', async () => {
  const { days, path, catalogMeeting } = await setup();
  const { body: template } = await api.post('/api/meetings').send({
    ...meeting, name: 'Weekday check-in', weekdays: [5, 2, 1, 4, 3],
  }).expect(201);
  expect(template.weekdays).toEqual([1, 2, 3, 4, 5]);
  const day = await createDay(days + first);
  await api.put(path + '/meetings/' + first).send({ ...write(day.patientVersion), meetingId: template.id }).expect(200);
  const { body: beforeRefresh } = await api.get(days + first).expect(200);
  expect(beforeRefresh.refreshReview.changes).toContainEqual({
    kind: 'meeting', before: null,
    after: { meetingId: template.id, rules: { ...meeting, name: template.name, weekdays: [1, 2, 3, 4, 5] } },
  });
  const refreshed = await change(days + first, day.version, { kind: 'refresh', baselineToken: beforeRefresh.refreshReview.token });
  expect(refreshed.meetings.map(({ meetingId }: { meetingId: string }) => meetingId)).toContain(template.id);
  await api.put('/api/meetings/' + template.id).send({ ...meeting, weekdays: [6] }).expect(200);
  const friday = await createDay(days + '2026-11-27');
  const saturdayUrl = days + '2026-11-28';
  const saturday = await createDay(saturdayUrl);
  const monday = await createDay(days + '2026-11-30');
  expect(monday.meetings.map(({ meetingId }: { meetingId: string }) => meetingId)).toContain(template.id);
  expect(friday.meetings.map(({ meetingId }: { meetingId: string }) => meetingId)).toContain(template.id);
  expect(saturday.meetings.map(({ meetingId }: { meetingId: string }) => meetingId)).not.toContain(template.id);
  expect(saturday.meetings.map(({ meetingId }: { meetingId: string }) => meetingId)).toContain(catalogMeeting.id);
  expect(saturday.refreshReview).toBeNull();
  const { body: ongoing } = await api.get(path + '/meetings/2026-11-28').expect(200);
  expect(ongoing.meetings).toContainEqual({
    meetingId: template.id, rules: { ...meeting, name: template.name, weekdays: [1, 2, 3, 4, 5] },
  });
  const future = await change(saturdayUrl, saturday.version, { kind: 'meeting', scope: 'future', meetingId: template.id });
  expect(future.meetings.map(({ meetingId }: { meetingId: string }) => meetingId)).not.toContain(template.id);
  const today = await change(saturdayUrl, future.version, { kind: 'meeting', scope: 'today', meetingId: template.id });
  expect(today.meetings.map(({ meetingId }: { meetingId: string }) => meetingId)).toContain(template.id);
});

it('refuses to roll back weekdays still present in a patient day snapshot', async () => {
  const { days, path, catalogMeeting } = await setup();
  await api.put(path + '/meetings/' + first).send({
    ...write(3), meetingId: catalogMeeting.id, value: { ...meeting, weekdays: [2] },
  }).expect(200);
  await createDay(days + first);
  await api.put(path + '/meetings/' + first).send({
    ...write(4), meetingId: catalogMeeting.id, value: meeting,
  }).expect(200);
  const database = app.get(DataSource);
  await database.query("UPDATE patient_meeting_revision SET rules = json_remove(rules, '$.weekdays') WHERE rules IS NOT NULL");
  await rollBackTo(database, MeetingWeekdays1795564800017.name);
  await expect(database.undoLastMigration()).rejects.toThrow('Event weekdays cannot be represented');
});
