import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DayPlan, ScheduleProposal } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { databaseOptions } from '../src/database/data-source';
import { PatientScheduleActivity1795564800016 } from '../src/database/migrations/PatientScheduleActivity';
import { rollBackTo } from './roll-back-to';
import { createApp } from '../src/main';
import { staffSession } from './staff-session';

const key = () => ({ idempotencyKey: randomUUID() });
const dayDate = '2026-11-24';
const instant = (time: string) => dayDate + 'T' + time + ':00.000Z';
let app: Awaited<ReturnType<typeof createApp>>;
let doctor: Awaited<ReturnType<typeof staffSession>>;

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(instant('07:30')));
  app = await createApp(':memory:');
  await app.init();
  doctor = await staffSession(app);
});

afterEach(async () => {
  await app.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function login(username: string) {
  const agent = request.agent(app.getHttpServer());
  await agent.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
  return agent;
}

async function setupPatient() {
  const { body: patient } = await doctor.post('/api/patients').send({ password: 'test', ...key(), name: 'Activity example', medicationWindow: null }).expect(201);
  const path = '/api/patients/' + patient.id;
  return { patient, path, activity: path + '/activity' };
}

it('filters private request text before merging it with shared meals and keeps the request creation time', async () => {
  const { patient, activity } = await setupPatient();
  const sender = await login(patient.username);
  const nurse = await login('test.nurse');
  const { body: recipients } = await sender.get('/api/me/request-recipients').expect(200);
  const doctorId = recipients.find(({ name }: { name: string }) => name === 'Test Doctor').id;
  const nurseId = recipients.find(({ name }: { name: string }) => name === 'Test Nurse').id;
  const path = '/api/me/requests';
  const { body: message } = await sender.post(path).send({ ...key(), recipientId: doctorId, message: 'Doctor message' }).expect(201);
  vi.setSystemTime(new Date(instant('07:32')));
  const { body: privateMessage } = await sender.post(path).send({ ...key(), recipientId: nurseId, message: 'Nurse message' }).expect(201);
  vi.setSystemTime(new Date(instant('07:33')));
  const { body: meal } = await sender.post(path).send({ ...key(), meal: 'Chicken & Rice', mealDate: dayDate, notes: 'Meal note' }).expect(201);
  vi.setSystemTime(new Date(instant('07:34')));
  await doctor.put('/api/staff/requests/' + message.id).send({ status: 'in-progress' }).expect(200);

  await doctor.get(activity).expect(200).expect(({ body }) => {
    expect(body.entries).toMatchObject([
      { kind: 'meal-request', id: meal.id, recordedAt: instant('07:33'), notes: 'Meal note' },
      { kind: 'message-request', id: message.id, recordedAt: instant('07:30'), message: 'Doctor message', status: 'in-progress' },
    ]);
    expect(JSON.stringify(body)).not.toContain('Nurse message');
  });
  await nurse.get(activity).expect(200).expect(({ body }) => {
    expect(body.entries.map(({ id }: { id: string }) => id)).toEqual([meal.id, privateMessage.id]);
    expect(JSON.stringify(body)).not.toContain('Doctor message');
  });
  await sender.get(activity).expect(403);
  await request(app.getHttpServer()).get(activity).expect(401);
});

it('records only applied changes and orders outcome revisions by recorded time', async () => {
  const { path, activity } = await setupPatient();
  await doctor.put('/api/clinic-settings').send({ timezone: 'UTC', medicationWindow: { start: '08:00', end: '12:00' } }).expect(200);
  const { body: medication } = await doctor.post('/api/medications').send({
    name: 'Example tablet', strengthForm: 'Test form', doseInstructions: '', requiredCount: 2, dailyMaximum: 2,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  }).expect(201);
  const dayPath = path + '/days/' + dayDate;
  const { body: draft }: { body: DayPlan } = await doctor.post(dayPath).send(key()).expect(201);
  await doctor.get(activity).expect(200, { entries: [], hasMore: false });

  const edit = { ...key(), expectedVersion: draft.version, kind: 'medication', medicationId: medication.id };
  const { body: edited }: { body: DayPlan } = await doctor.put(dayPath).send(edit).expect(200);
  await doctor.put(dayPath).send(edit).expect(200, edited);
  const dose = edited.obligations[0]!;
  const schedule = '/api/days/' + edited.id;
  vi.setSystemTime(new Date(instant('07:35')));
  const { body: pinned }: { body: DayPlan } = await doctor.put(schedule + '/doses/' + dose.id + '/pin')
    .send({ ...key(), expectedVersion: edited.version, pinnedAt: instant('08:00') }).expect(200);
  vi.setSystemTime(new Date(instant('07:40')));
  const { body: proposal }: { body: ScheduleProposal } = await doctor.post(schedule + '/schedule-preview')
    .send({ ...key(), expectedVersion: pinned.version }).expect(201);
  await doctor.get(activity).expect(200).expect(({ body }) => {
    expect(body.entries.map(({ action }: { action: string }) => action)).toEqual(['dose-pinned', 'medication-changed']);
  });
  vi.setSystemTime(new Date(instant('07:45')));
  const apply = { ...key(), expectedVersion: pinned.version, proposalId: proposal.id };
  const { body: applied }: { body: DayPlan } = await doctor.post(schedule + '/schedule-apply').send(apply).expect(200);
  await doctor.post(schedule + '/schedule-apply').send(apply).expect(200, applied);
  await doctor.post(schedule + '/schedule-apply').send({ ...apply, ...key() }).expect(409);

  vi.setSystemTime(new Date(instant('09:30')));
  const { body: saved } = await doctor.post('/api/doses/' + dose.id + '/events').send({
    ...key(), expectedVersion: applied.version, status: 'given', occurredAt: instant('08:00'),
  }).expect(201);
  vi.setSystemTime(new Date(instant('09:35')));
  await doctor.post('/api/events/' + saved.event.id + '/corrections').send({
    ...key(), expectedVersion: saved.ownerDayVersion, status: 'missed',
  }).expect(201);
  await doctor.get(activity).expect(200).expect(({ body }) => {
    expect(body.entries).toMatchObject([
      { kind: 'administration', eventKind: 'correction', dayDate, obligationId: dose.id, status: 'missed', recordedAt: instant('09:35'), occurredAt: null },
      { kind: 'administration', eventKind: 'recorded', dayDate, obligationId: dose.id, status: 'given', recordedAt: instant('09:30'), occurredAt: instant('08:00') },
      { kind: 'schedule', action: 'schedule-applied', dayDate, recordedAt: instant('07:45') },
      { kind: 'schedule', action: 'dose-pinned', dayDate, obligationId: dose.id, recordedAt: instant('07:35') },
      { kind: 'schedule', action: 'medication-changed', dayDate, recordedAt: instant('07:30') },
    ]);
  });
  const database = app.get(DataSource);
  await rollBackTo(database, PatientScheduleActivity1795564800016.name);
  await expect(database.undoLastMigration()).rejects.toThrow('Schedule activity cannot be represented');
  await database.runMigrations();
  await doctor.get(activity).expect(200).expect(({ body }) => expect(body.entries).toHaveLength(5));
});
it('keeps the medication label recorded with an outcome after the patient day is renamed', async () => {
  const { path, activity } = await setupPatient();
  const rules = {
    name: 'Original tablet', strengthForm: 'Original form', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  };
  const { body: medication } = await doctor.post('/api/medications').send(rules).expect(201);
  const dayPath = path + '/days/' + dayDate;
  const { body: draft }: { body: DayPlan } = await doctor.post(dayPath).send(key()).expect(201);
  const edit = { kind: 'medication', medicationId: medication.id };
  const { body: day }: { body: DayPlan } = await doctor.put(dayPath)
    .send({ ...key(), ...edit, expectedVersion: draft.version }).expect(200);
  const dose = day.obligations[0]!;
  const { body: saved } = await doctor.post('/api/doses/' + dose.id + '/events')
    .send({ ...key(), expectedVersion: day.version, status: 'delayed' }).expect(201);
  const { body: renamed }: { body: DayPlan } = await doctor.put(dayPath).send({
    ...key(), ...edit, expectedVersion: saved.ownerDayVersion,
    value: { ...rules, name: 'Renamed tablet', strengthForm: 'Renamed form' },
  }).expect(200);
  expect(renamed.obligations[0]!.medication.rules.name).toBe('Renamed tablet');
  await doctor.get(activity).expect(200).expect(({ body }) => {
    expect(body.entries).toContainEqual(expect.objectContaining({
      kind: 'administration', id: saved.event.id, status: 'delayed', medicationName: rules.name,
    }));
  });
  expect(await app.get(DataSource).query(`
    SELECT correction_strength_form AS strengthForm FROM administration_event WHERE id = ?
  `, [saved.event.id])).toEqual([{ strengthForm: rules.strengthForm }]);
});


it.each(['hosted', 'master'])('upgrades a %s migration history without losing patient or event data', async (history) => {
  const folder = await mkdtemp(join(tmpdir(), 'medspread-merge-'));
  const database = join(folder, 'test.sqlite');
  const options = databaseOptions(database);
  const migrations = options.migrations as (new () => { constructor: { name: string } })[];
  const omitted = history === 'hosted' ? ['MeetingWeekdays1795564800017', 'CustomEvents1795564800018'] : ['PatientPasswords1795564800017'];
  const original = new DataSource({ ...options, migrations: migrations.filter((migration) => !omitted.includes(migration.name)) });
  let upgraded: DataSource | undefined;
  try {
    await original.initialize();
    await original.query("INSERT INTO patient (id, name, username, version) VALUES ('patient', 'Example', 'example', 1)");
    await original.query("INSERT INTO meeting (id, name, start_time, duration_minutes) VALUES ('meeting', 'Example event', '10:00', 60)");
    if (history === 'hosted') await original.query("UPDATE patient SET password_hash = 'stored-hash'");
    else await original.query("UPDATE meeting SET weekdays = '[1,3]'");
    await original.destroy();
    upgraded = await new DataSource(options).initialize();
    const [patient] = await upgraded.query('SELECT name, username, password_hash FROM patient');
    const [meeting] = await upgraded.query('SELECT name, weekdays FROM meeting');
    expect(patient).toEqual({ name: 'Example', username: 'example', password_hash: history === 'hosted' ? 'stored-hash' : null });
    expect(meeting).toEqual({ name: 'Example event', weekdays: history === 'master' ? '[1,3]' : null });
    const applied: { name: string }[] = await upgraded.query('SELECT name FROM migrations');
    expect(applied.filter(({ name }) => name === 'PatientPasswords1795564800017')).toHaveLength(1);
    expect(applied.filter(({ name }) => name === 'MeetingWeekdays1795564800017')).toHaveLength(1);
    expect(applied.filter(({ name }) => name === 'CustomEvents1795564800018')).toHaveLength(1);
  } finally {
    if (upgraded?.isInitialized) await upgraded.destroy();
    if (original.isInitialized) await original.destroy();
    await rm(folder, { recursive: true, force: true });
  }
});
