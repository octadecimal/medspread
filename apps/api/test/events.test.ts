import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EventAudience } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CustomEvents1795564800018 } from '../src/database/migrations/CustomEvents';
import { myDayChanges } from '../src/days/my-day-changes';
import { createApp } from '../src/main';
import { readNotificationCandidates } from '../src/notifications/notification-candidates';
import { PatientEntity } from '../src/patients/patient.entities';
import { rollBackTo } from './roll-back-to';
import { staffSession } from './staff-session';

let folder: string;
let app: Awaited<ReturnType<typeof createApp>>;
let api: Awaited<ReturnType<typeof staffSession>>;

const key = () => ({ idempotencyKey: randomUUID() });
const details = { name: 'Custom group', startTime: '10:00', durationMinutes: 30 };
const clinic = { kind: 'clinic' } as const;
const once = (date: string, audience: EventAudience = clinic) => ({ ...details, audience, schedule: { kind: 'once', date } });
const weekly = (startDate: string, startTime = details.startTime) =>
  ({ ...details, startTime, audience: clinic, schedule: { kind: 'weekly', startDate, weekdays: [1, 2, 3, 4, 5] } });

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', '1');
  folder = await mkdtemp(join(tmpdir(), 'medspread-events-'));
  app = await createApp(join(folder, 'events.sqlite'));
  await app.init();
  api = await staffSession(app);
});

afterEach(async () => {
  await app.close();
  await rm(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function patient(name: string): Promise<string> {
  const { body } = await api.post('/api/patients').send({ ...key(), name, password: 'test', medicationWindow: null }).expect(201);
  return body.id;
}

function dayUrl(id: string, date: string) {
  return '/api/patients/' + id + '/days/' + date;
}

async function dayEvents(id: string, date: string) {
  return (await api.post(dayUrl(id, date)).send(key()).expect(201)).body.meetings;
}

async function create(definition: object) {
  return (await api.post('/api/events').send({ ...key(), definition }).expect(201)).body;
}

async function change(id: string, expectedVersion: number, payload: object) {
  return (await api.put('/api/events/' + id).send({ ...key(), expectedVersion, ...payload }).expect(200)).body;
}

it('saves a selected-patient one-off atomically and keeps its identity out of the template catalog', async () => {
  const first = await patient('First Patient');
  const second = await patient('Second Patient');
  const other = await patient('Other Patient');
  const date = '2026-12-08';
  const input = { ...key(), definition: once(date, { kind: 'patients', patientIds: [first, second] }) };
  const { body: event } = await api.post('/api/events').send(input).expect(201);
  await api.post('/api/events').send(input).expect(201, event);
  await api.get('/api/events').expect(200, [event]);
  await api.get('/api/events/' + event.id).expect(200, event);
  const patientApi = request.agent(app.getHttpServer());
  const { body: { username } } = await api.get('/api/patients/' + first).expect(200);
  await patientApi.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
  await patientApi.get('/api/events').expect(403);
  await patientApi.get('/api/events/' + event.id).expect(403);
  await patientApi.post('/api/events').send(input).expect(403);
  await patientApi.put('/api/events/' + event.id).send({}).expect(403);
  await api.post('/api/events').set('Origin', 'https://example.invalid').send(input).expect(403);
  await api.get('/api/meetings').expect(200, []);
  await api.get('/api/meetings/' + event.id).expect(404);
  await api.put('/api/meetings/' + event.id).send(details).expect(404);
  await api.delete('/api/meetings/' + event.id).expect(404);
  await api.put('/api/patients/' + first + '/meetings/' + date)
    .send({ ...key(), expectedVersion: 1, meetingId: event.id }).expect(400);
  for (const id of [first, second]) {
    expect(await dayEvents(id, date)).toMatchObject([{ meetingId: event.id, customEventId: event.id, rules: details }]);
  }
  expect(await dayEvents(other, date)).toEqual([]);
  expect(await dayEvents(first, '2026-12-09')).toEqual([]);
});

it('projects a weekly clinic event for later patients and notifies each affected patient after commit', async () => {
  const first = await patient('First Patient');
  const second = await patient('Second Patient');
  const changes: unknown[] = [];
  const subscription = myDayChanges(app.get(DataSource)).subscribe((value) => changes.push(value.patientId));
  try {
    const event = await create(weekly('2026-12-05'));
    expect(changes.sort()).toEqual([first, second].sort());
    const later = await patient('Later Patient');
    expect(await dayEvents(later, '2026-12-05')).toEqual([]);
    expect(await dayEvents(later, '2026-12-07')).toMatchObject([{ customEventId: event.id }]);
  } finally {
    subscription.unsubscribe();
  }
});

it.each([false, true])('supersedes later effective revisions with a later write (cancelled: %s)', async (cancelled) => {
  const id = await patient('Example Patient');
  const event = await create(weekly('2026-10-01'));
  await change(event.id, 1, { scope: 'future', date: '2026-12-01', definition: weekly('2026-12-01', '11:00') });
  await change(event.id, 2, {
    scope: 'occurrence', date: '2026-12-08', occurrence: { ...details, startTime: '12:00', audience: clinic },
  });
  await change(event.id, 3, {
    scope: 'future', date: '2026-11-01', definition: cancelled ? null : weekly('2026-11-01', '13:00'),
  });
  const startTimes = async (date: string) =>
    (await dayEvents(id, date)).map(({ rules }: { rules: typeof details }) => rules.startTime);
  expect(await startTimes('2026-10-05')).toEqual(['10:00']);
  expect(await startTimes('2026-11-02')).toEqual(cancelled ? [] : ['13:00']);
  expect(await startTimes('2026-12-07')).toEqual(cancelled ? [] : ['13:00']);
  expect(await startTimes('2026-12-08')).toEqual(cancelled ? [] : ['12:00']);
});

it('moves a one-off twice without resurrecting either previous date', async () => {
  const id = await patient('Example Patient');
  const event = await create(once('2026-12-10'));
  await change(event.id, 1, { scope: 'future', date: '2026-12-10', definition: once('2027-01-10') });
  await change(event.id, 2, { scope: 'future', date: '2026-12-05', definition: once('2026-12-05') });
  expect(await dayEvents(id, '2026-12-05')).toMatchObject([{ customEventId: event.id }]);
  expect(await dayEvents(id, '2026-12-10')).toEqual([]);
  expect(await dayEvents(id, '2027-01-10')).toEqual([]);
});

it('keeps local overrides and rejects future patient writes and stale refresh reviews after a shared change', async () => {
  const first = await patient('Example Patient');
  const second = await patient('Another Patient');
  const date = '2026-12-07';
  const firstUrl = dayUrl(first, date);
  const secondUrl = dayUrl(second, date);
  await dayEvents(first, date);
  await dayEvents(second, date);
  const event = await create(weekly(date));
  const { body: before } = await api.get(firstUrl).expect(200);
  expect(before.meetings).toEqual([]);
  await api.get('/api/patient-day-summaries?date=' + date + '&patientId=' + first)
    .expect(200).expect(({ body }) => expect(body).toMatchObject([{ day: { needsRefresh: true } }]));
  expect(before.refreshReview.changes).toMatchObject([{ kind: 'meeting', after: { customEventId: event.id } }]);
  await change(event.id, 1, { scope: 'future', date, definition: weekly(date, '11:00') });
  await api.put(firstUrl).send({
    ...key(), expectedVersion: before.version, kind: 'refresh', baselineToken: before.refreshReview.token,
  }).expect(409);
  const refresh = async (url: string) => {
    const { body } = await api.get(url).expect(200);
    return (await api.put(url).send({
      ...key(), expectedVersion: body.version, kind: 'refresh', baselineToken: body.refreshReview.token,
    }).expect(200)).body;
  };
  const firstDay = await refresh(firstUrl);
  const secondDay = await refresh(secondUrl);
  const edit = { kind: 'meeting', meetingId: event.id, value: { ...details, startTime: '13:30' } };
  await api.put(firstUrl).send({
    ...key(), ...edit, expectedVersion: firstDay.version, expectedPatientVersion: firstDay.patientVersion, scope: 'future',
  }).expect(400);
  await api.put(firstUrl).send({ ...key(), ...edit, expectedVersion: firstDay.version, scope: 'today' }).expect(200);
  await api.put(secondUrl).send({
    ...key(), ...edit, expectedVersion: secondDay.version, scope: 'today', value: null,
  }).expect(200);
  await change(event.id, 2, { scope: 'occurrence', date, occurrence: null });
  const { body: edited } = await api.get(firstUrl).expect(200);
  expect(edited.meetings).toMatchObject([{ customEventId: event.id, source: 'day', rules: { startTime: '13:30' } }]);
  expect(edited.refreshReview).toBeNull();
  const { body: removed } = await api.get(secondUrl).expect(200);
  expect(removed.meetings).toEqual([]);
  expect(removed.refreshReview).toBeNull();
  expect(await dayEvents(first, '2026-12-14')).toMatchObject([{ customEventId: event.id, rules: { startTime: '11:00' } }]);
});

it('uses definition scope for one-offs and ignores existing weekly exceptions after conversion', async () => {
  const id = await patient('Example Patient');
  const date = '2026-12-08';
  const event = await create(weekly('2026-12-07'));
  const occurrence = { ...details, audience: clinic };
  const exception = { scope: 'occurrence', date, occurrence };
  await change(event.id, 1, exception);
  await change(event.id, 2, { scope: 'future', date: '2026-12-07', definition: once('2026-12-10') });
  await api.put('/api/events/' + event.id).send({
    ...key(), ...exception, date: '2026-12-10', expectedVersion: 3,
  }).expect(400);
  expect(await dayEvents(id, date)).toEqual([]);
  expect(await dayEvents(id, '2026-12-10')).toMatchObject([{ customEventId: event.id }]);
});

it('rejects invalid and stale writes and keeps historical snapshots for archived patients', async () => {
  const id = await patient('Example Patient');
  const date = '2026-12-07';
  const audience: EventAudience = { kind: 'patients', patientIds: [id] };
  await api.post('/api/events').send({ ...key(), definition: once('2026-02-30') }).expect(400);
  await api.post('/api/events').send({
    ...key(), definition: { ...weekly(date), schedule: { kind: 'weekly', startDate: date, weekdays: [1, 1] } },
  }).expect(400);
  await api.post('/api/events').send({
    ...key(), definition: once(date, { kind: 'patients', patientIds: [randomUUID()] }),
  }).expect(400);
  await api.get('/api/events').expect(200, []);
  expect(await app.get(DataSource).query('SELECT id FROM meeting')).toEqual([]);

  const event = await create(once(date, audience));
  const url = dayUrl(id, date);
  expect(await dayEvents(id, date)).toMatchObject([{ customEventId: event.id }]);
  const dormant = dayUrl(id, '2026-12-08');
  expect(await dayEvents(id, '2026-12-08')).toEqual([]);
  await api.post('/api/patients/' + id + '/archive').send({ ...key(), expectedVersion: 1 }).expect(200);
  await api.post('/api/events').send({ ...key(), definition: once(date, audience) }).expect(400);
  const edit = { ...key(), expectedVersion: 1, scope: 'future', date, definition: once('2026-12-08', audience) };
  const { body: moved } = await api.put('/api/events/' + event.id).send(edit).expect(200);
  await api.put('/api/events/' + event.id).send(edit).expect(200, moved);
  await api.put('/api/events/' + event.id).send({ ...edit, ...key() }).expect(409);
  await api.get(url).expect(200).expect(({ body }) => {
    expect(body.meetings).toMatchObject([{ customEventId: event.id }]);
    expect(body.refreshReview).toBeNull();
  });
  await api.get(dormant).expect(200).expect(({ body }) => {
    expect(body.meetings).toEqual([]);
    expect(body.refreshReview).toBeNull();
  });
});

it('keeps grouped attendance on cancellation and rejects data-losing rollback before a reset', async () => {
  const first = await patient('First Patient');
  const second = await patient('Second Patient');
  const date = '2026-12-07';
  const event = await create(weekly(date));
  const [firstMeeting] = await dayEvents(first, date);
  await dayEvents(second, date);
  const rosterUrl = '/api/staff/groups?date=' + date;
  const { body: [session] } = await api.get(rosterUrl).expect(200);
  expect(session).toMatchObject({ meetingId: event.id, participants: [{ patientId: first }, { patientId: second }] });
  const attendanceUrl = '/api/staff/groups/assignments/' + firstMeeting.id + '/attendance';
  await api.put(attendanceUrl).send({
    ...key(), expectedVersion: 0, expectedDayVersion: 1, sessionId: session.id, status: 'attended',
  }).expect(200);
  await change(event.id, 1, { scope: 'occurrence', date, occurrence: null });
  const day = dayUrl(first, date);
  const { body: before } = await api.get(day).expect(200);
  expect(before.meetings).toHaveLength(1);
  await api.put(day).send({ ...key(), expectedVersion: before.version, kind: 'refresh', baselineToken: before.refreshReview.token }).expect(200);
  const { body: [remaining] } = await api.get(rosterUrl).expect(200);
  expect(remaining.participants).toMatchObject([{ patientId: second }]);
  const database = app.get(DataSource);
  expect(await database.query('SELECT status FROM group_attendance')).toEqual([{ status: 'attended' }]);
  await rollBackTo(database, CustomEvents1795564800018.name);
  await expect(database.undoLastMigration()).rejects.toThrow('Custom events cannot be represented');
  await database.runMigrations();
  await api.post('/api/debug/seed-clinic').expect(204);
  expect(await database.query('SELECT meeting_id FROM patient_meeting_revision WHERE meeting_id = ?', [event.id])).toEqual([]);
  await api.delete('/api/debug/database').expect(204);
  const signedBackIn = await staffSession(app);
  await signedBackIn.get('/api/events').expect(200, []);
  expect(await database.query('SELECT id FROM meeting')).toEqual([]);
});

it('notifies old and new selected audiences when a future edit starts on an off-day', async () => {
  const first = await patient('First Patient');
  const second = await patient('Second Patient');
  await patient('Unrelated Patient');
  const date = '2026-12-05';
  const event = await create({
    ...weekly(date), audience: { kind: 'patients', patientIds: [first] },
  });
  const notifications: (string | undefined)[] = [];
  const subscription = myDayChanges(app.get(DataSource)).subscribe(({ patientId }) => notifications.push(patientId));
  try {
    const input = {
      ...key(), expectedVersion: 1, scope: 'future', date,
      definition: { ...weekly(date), audience: { kind: 'patients', patientIds: [second] } },
    };
    const update = () => api.put('/api/events/' + event.id);
    await update().send({ ...input, expectedVersion: 99 }).expect(409);
    expect(notifications).toEqual([]);
    const { body } = await update().send(input).expect(200);
    expect(notifications.sort()).toEqual([first, second].sort());
    await update().send(input).expect(200, body);
    expect(notifications).toHaveLength(2);
  } finally {
    subscription.unsubscribe();
  }
});

it('keeps an approved custom event in My Day and reminders until staff refresh it', async () => {
  const date = '2026-12-07';
  const at = (time: string) => date + 'T' + time + ':00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at('09:50')));
  await api.put('/api/clinic-settings').send({
    timezone: 'UTC', medicationWindow: { start: '08:00', end: '19:00' },
  }).expect(200);
  const id = await patient('Example Patient');
  const event = await create(weekly(date));
  const url = dayUrl(id, date);
  const { body: draft } = await api.post(url).send(key()).expect(201);
  const scheduleUrl = '/api/days/' + draft.id + '/schedule-';
  const { body: proposal } = await api.post(scheduleUrl + 'preview').send({ ...key(), expectedVersion: draft.version }).expect(201);
  await api.post(scheduleUrl + 'apply')
    .send({ ...key(), expectedVersion: draft.version, proposalId: proposal.id }).expect(200);
  const patientApi = request.agent(app.getHttpServer());
  const { body: { username } } = await api.get('/api/patients/' + id).expect(200);
  await patientApi.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
  const { manager } = app.get(DataSource);
  const active = await manager.findOneByOrFail(PatientEntity, { id });
  const candidates = () => readNotificationCandidates(manager, active, Date.parse(at('09:50')));
  await change(event.id, 1, { scope: 'future', date, definition: weekly(date, '11:00') });
  await patientApi.get('/api/me/day').expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ scheduleStatus: 'approved', items: [{ scheduledAt: at('10:00'), kind: 'meeting' }] });
  });
  expect(await candidates()).toMatchObject([{ kind: 'group', body: 'Your event starts at 10:00 AM.' }]);
  const { body: previous } = await api.get(url).expect(200);
  const { body: refreshed } = await api.put(url).send({
    ...key(), expectedVersion: previous.version, kind: 'refresh', baselineToken: previous.refreshReview.token,
  }).expect(200);
  expect(refreshed).toMatchObject({ scheduleStatus: 'needs-review', meetings: [{ rules: { startTime: '11:00' } }] });
  await patientApi.get('/api/me/day').expect(200).expect(({ body }) => {
    expect(body).toMatchObject({
      scheduleStatus: 'unavailable', unavailableReason: 'staff-updating', items: [{ scheduledAt: at('11:00'), kind: 'meeting' }],
    });
  });
  expect(await candidates()).toEqual([]);
});

it('keeps a monthly 31st anchor through short months and off-date future edits', async () => {
  const id = await patient('Monthly Patient');
  const startDate = '2027-01-31';
  const definition = { ...details, audience: clinic, schedule: { kind: 'monthly', startDate } };
  const event = await create(definition);
  expect(await dayEvents(id, startDate)).toMatchObject([{ customEventId: event.id }]);
  await change(event.id, 1, { scope: 'future', date: '2027-02-15', definition: { ...definition, startTime: '11:00' } });
  expect(await dayEvents(id, '2027-02-28')).toEqual([]);
  expect(await dayEvents(id, '2027-03-30')).toEqual([]);
  expect(await dayEvents(id, '2027-03-31')).toMatchObject([{ rules: { startTime: '11:00' } }]);
  await change(event.id, 2, { scope: 'occurrence', date: '2027-05-31', occurrence: null });
  expect(await dayEvents(id, '2027-05-31')).toEqual([]);
  await change(event.id, 3, { scope: 'occurrence', date: '2027-05-31', occurrence: { ...details, audience: clinic } });
  const { body } = await api.get(dayUrl(id, '2027-05-31')).expect(200);
  expect(body.refreshReview.changes).toMatchObject([{ after: { rules: { startTime: '10:00' } } }]);
  expect(await dayEvents(id, '2027-07-31')).toMatchObject([{ rules: { startTime: '11:00' } }]);
});
