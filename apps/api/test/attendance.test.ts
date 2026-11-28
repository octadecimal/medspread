import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DayPlan, Meeting, Patient } from '@medspread/contracts';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/main';
import { staffSession } from './staff-session';

// Allow time for file-backed SQLite writes and password hashing on Windows CI.
vi.setConfig({ testTimeout: 15_000 });

const date = '2026-11-24';
const group = { name: 'Skills group', startTime: '09:00', durationMinutes: 45 };
const rosterUrl = '/api/staff/groups?date=' + date;
const key = () => ({ idempotencyKey: randomUUID() });
const attendanceUrl = (day: DayPlan) => '/api/staff/groups/assignments/' + day.meetings[0]!.id + '/attendance';

let folder: string;
let app: Awaited<ReturnType<typeof createApp>>;
let api: Awaited<ReturnType<typeof staffSession>>;

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  folder = await mkdtemp(join(tmpdir(), 'medspread-attendance-'));
  app = await createApp(join(folder, 'attendance.sqlite'));
  await app.init();
  api = await staffSession(app);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await app.close();
  await rm(folder, { recursive: true, force: true });
});

async function createMeeting(): Promise<Meeting> {
  return (await api.post('/api/meetings').send(group).expect(201)).body;
}

async function enrolled(name: string, meetingId: string, createDay = true) {
  const patient: Patient = (await api.post('/api/patients').send({ password: 'test', ...key(), name, medicationWindow: null }).expect(201)).body;
  const path = '/api/patients/' + patient.id;
  const assigned = await api.put(path + '/meetings/' + date).send({ ...key(), expectedVersion: patient.version, meetingId }).expect(200);
  const dayPath = path + '/days/' + date;
  const day: DayPlan | undefined = createDay ? (await api.post(dayPath).send(key()).expect(201)).body : undefined;
  return { patient, path, dayPath, day: day!, version: assigned.body.version as number };
}

async function editGroup(dayPath: string, version: number, meetingId: string, value: typeof group | null): Promise<DayPlan> {
  return (await api.put(dayPath).send({ ...key(), expectedVersion: version, kind: 'meeting', meetingId, value }).expect(200)).body;
}

it('groups saved rosters by template identity and session time, excluding absent and archived patients', async () => {
  const template = await createMeeting();
  const duplicate = await createMeeting();
  await enrolled('Ada', template.id);
  await enrolled('Bea', template.id);
  const carla = await enrolled('Carla', template.id);
  await editGroup(carla.dayPath, carla.day.version, template.id, { ...group, startTime: '10:00' });
  await enrolled('Dora', duplicate.id);
  await enrolled('Missing day', template.id, false);
  const archived = await enrolled('Archived patient', template.id);
  await api.post(archived.path + '/archive').send({ ...key(), expectedVersion: archived.version }).expect(200);

  const { body: sessions } = await api.get(rosterUrl).expect(200);
  expect(sessions).toHaveLength(3);
  expect(sessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ meetingId: template.id, date, startTime: '09:00', durationMinutes: 45,
      participants: [expect.objectContaining({ patientName: 'Ada', attendance: null }), expect.objectContaining({ patientName: 'Bea', attendance: null })] }),
    expect.objectContaining({ meetingId: template.id, startTime: '10:00', participants: [expect.objectContaining({ patientName: 'Carla' })] }),
    expect.objectContaining({ meetingId: duplicate.id, startTime: '09:00', participants: [expect.objectContaining({ patientName: 'Dora' })] }),
  ]));
  await api.get('/api/staff/groups?date=2026-11-25').expect(200, []);
  await api.get('/api/staff/groups?date=2026-02-29').expect(400);
});

it('versions attendance separately, rejects stale contexts, and keeps the original session record after a move or removal', async () => {
  const template = await createMeeting();
  const { patient, path, dayPath, day, version } = await enrolled('Ada', template.id);
  const getSession = async () => (await api.get(rosterUrl).expect(200)).body[0];
  const original = await getSession();
  const url = attendanceUrl(day);
  const first = { ...key(), status: 'attended', sessionId: original.id, expectedDayVersion: day.version, expectedVersion: 0 };
  await api.put(url).send(first).expect(200, { status: 'attended', version: 1 });
  await api.put(url).send(first).expect(200, { status: 'attended', version: 1 });
  await api.put(url).send({ ...first, ...key(), status: 'missed' }).expect(409);
  await api.put(url).send({ ...first, ...key(), status: 'missed', expectedVersion: 1 }).expect(200, { status: 'missed', version: 2 });
  expect((await getSession()).participants[0].attendance).toEqual({ status: 'missed', version: 2 });
  expect((await api.get(dayPath).expect(200)).body).toEqual(day);

  const moved = await editGroup(dayPath, day.version, template.id, { ...group, startTime: '10:00' });
  const next = await getSession();
  expect(next.id).not.toBe(original.id);
  expect(next.participants[0].attendance).toBeNull();
  await api.put(url).send({ ...first, ...key(), expectedVersion: 2 }).expect(409);
  await api.put(url).send({ ...first, ...key(), expectedDayVersion: moved.version }).expect(409);
  await api.put(url).send({ ...first, ...key(), sessionId: next.id, status: 'declined', expectedDayVersion: moved.version })
    .expect(200, { status: 'declined', version: 1 });

  const removed = await editGroup(dayPath, moved.version, template.id, null);
  await api.get(rosterUrl).expect(200, []);
  await api.put(url).send({ ...first, ...key(), sessionId: next.id, expectedDayVersion: removed.version }).expect(409);
  const restored = await editGroup(dayPath, removed.version, template.id, group);
  expect((await getSession()).participants[0].attendance).toEqual({ status: 'missed', version: 2 });

  const patientApi = request.agent(app.getHttpServer());
  await patientApi.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  await patientApi.get(rosterUrl).expect(403);
  await patientApi.put(url).send({ ...first, ...key() }).expect(403);
  await api.post(path + '/archive').send({ ...key(), expectedVersion: version }).expect(200);
  await api.put(url).send({ ...first, ...key(), expectedDayVersion: restored.version, expectedVersion: 2 }).expect(409);
});
