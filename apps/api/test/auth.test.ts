import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthAccount, Patient } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/main';
import { databaseOptions } from '../src/database/data-source';
import { seedDevelopmentStaff } from '../src/database/seed-development-staff';

let app: Awaited<ReturnType<typeof createApp>>;
const doctor = { username: 'test.doctor', name: 'Test Doctor', jobTitle: 'Doctor', role: 'staff' };
const seededStaff = [
  { username: 'test.case.manager', name: 'Test Case Manager', jobTitle: 'Case Manager', role: 'staff' },
  doctor,
  { username: 'test.kitchen', name: 'Test Kitchen', jobTitle: 'Kitchen', role: 'staff' },
  { username: 'test.nurse', name: 'Test Nurse', jobTitle: 'Nurse', role: 'staff' },
  { username: 'test.tech', name: 'Test Tech', jobTitle: 'Tech', role: 'staff' },
  { username: 'test.therapist', name: 'Test Therapist', jobTitle: 'Therapist', role: 'staff' },
];

async function open(environment = 'development', database = ':memory:') {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', undefined);
  app = await createApp(database);
  await app.init();
  return request.agent(app.getHttpServer());
}

const login = (api: ReturnType<typeof request.agent>, username: string) =>
  api.post('/api/auth/login').send({ username, password: 'test' });
const key = () => ({ idempotencyKey: randomUUID() });

afterEach(async () => {
  await app?.close();
  vi.unstubAllEnvs();
});

it('requires a live staff session and revokes it on logout', async () => {
  const api = await open();
  await api.get('/api/health').expect(200, { status: 'ok' });
  await api.get('/api/patients').expect(401);
  await api.get('/api/patient-day-summaries?date=2026-11-24').expect(401);
  await api.put('/api/clinic-settings').send({}).expect(401);
  expect((await api.get('/api/auth/session').expect(200)).body).toBeNull();
  await login(api, doctor.username).set('Origin', 'https://example.invalid').expect(403);
  await api.post('/api/auth/login').send({ username: doctor.username, password: 'wrong' }).expect(401);
  await api.post('/api/auth/login').send({ username: doctor.username }).expect(400);
  await login(api, 'unknown').expect(401);
  await login(api, 'admin').expect(401);
  const signedIn = await login(api, doctor.username).expect(200, doctor);
  const cookie = signedIn.get('Set-Cookie')![0]!;
  expect(cookie).toMatch(/; HttpOnly/i);
  expect(cookie).toMatch(/; SameSite=Strict/i);
  await api.get('/api/auth/session').expect(200, doctor);
  await api.get('/api/patients').expect('Cache-Control', 'no-store').expect(200, []);
  await api.post('/api/auth/logout').set('Origin', 'https://example.invalid').expect(403);
  await api.post('/api/auth/logout').expect(204);
  await request(app.getHttpServer()).get('/api/patients').set('Cookie', cookie.split(';')[0]!).expect(401);
});

it('lists active accounts and keeps unique patient usernames stable through edits and archival', async () => {
  const staff = await open();
  await staff.get('/api/auth/accounts').expect(200, seededStaff);
  await login(staff, doctor.username).expect(200);
  const add = async (name: string): Promise<Patient> => (await staff.post('/api/patients')
    .send({ ...key(), name, medicationWindow: null }).expect(201)).body;
  const jane = await add('Jane Smith');
  const duplicate = await add('Jane Smith');
  const reserved = await add('Admin');
  expect([jane.username, duplicate.username, reserved.username]).toEqual(['jane.smith', 'jane.smith2', 'admin2']);
  await staff.get('/api/auth/accounts').expect(200, [
    ...seededStaff,
    { username: 'admin2', name: 'Admin', role: 'patient' },
    { username: 'jane.smith', name: 'Jane Smith', role: 'patient' },
    { username: 'jane.smith2', name: 'Jane Smith', role: 'patient' },
  ]);
  const patient = request.agent(app.getHttpServer());
  await login(patient, jane.username).expect(200, { username: 'jane.smith', name: 'Jane Smith', role: 'patient' });
  await patient.get('/api/patients').expect(403);
  await patient.get('/api/patient-day-summaries?date=2026-11-24').expect(403);
  await patient.get('/api/patient-day-summaries?date=2026-11-24&patientId=' + jane.id).expect(403);
  await patient.get('/api/patients/' + jane.id).expect(403);
  await patient.put('/api/patients/' + jane.id).send({}).expect(403);
  const path = '/api/patients/' + jane.id;
  await staff.put(path).send({ ...key(), expectedVersion: 1, name: 'New name', medicationWindow: null }).expect(200)
    .expect(({ body }) => expect(body.username).toBe('jane.smith'));
  await patient.get('/api/auth/session').expect(200, { username: 'jane.smith', name: 'New name', role: 'patient' });
  await staff.post(path + '/archive').send({ ...key(), expectedVersion: 2 }).expect(200);
  expect((await patient.get('/api/auth/session').expect(200)).body).toBeNull();
  await login(patient, jane.username).expect(401);
  expect((await staff.get('/api/auth/accounts').expect(200)).body.map((account: AuthAccount) => account.username))
    .toEqual([...seededStaff.map(({ username }) => username), 'admin2', 'jane.smith2']);
  expect((await add('Jane Smith')).username).toBe('jane.smith3');
  expect((await add('李 雷')).username).toBe('李.雷');
  expect((await add('✨')).username).toBe('patient');
});

it('keeps development seeding, account discovery and login disabled in production', async () => {
  const api = await open('production');
  expect(await app.get(DataSource).query('SELECT username FROM staff_member')).toEqual([]);
  await api.get('/api/auth/accounts').expect(404);
  await login(api, doctor.username).expect(404);
  await api.get('/api/patients').expect(401);
  expect((await api.get('/api/auth/session').expect(200)).body).toBeNull();
});

it('backfills patients and existing patient write receipts when upgrading a database', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'medspread-auth-'));
  const database = join(folder, 'auth.sqlite');
  const options = databaseOptions(database);
  const legacy = new DataSource({
    ...options, migrations: Object.values(options.migrations ?? {}).filter((migration) =>
      typeof migration === 'function' && Number(migration.name.slice(-13)) <= 1795564800008),
  });
  const first = { id: randomUUID(), name: 'Jane Smith', medicationWindow: null, archivedAt: null, version: 1 };
  const input = { ...key(), name: 'Jane Smith', medicationWindow: null };
  try {
    await legacy.initialize();
    await legacy.query('INSERT INTO patient (id, name, version) VALUES (?, ?, 1), (?, ?, 1), (?, ?, 1), (?, ?, 1)',
      [first.id, first.name, randomUUID(), first.name, randomUUID(), 'Admin', randomUUID(), 'Test Doctor']);
    await legacy.query('INSERT INTO mutation_receipt (key, request, response) VALUES (?, ?, ?)',
      [input.idempotencyKey, JSON.stringify(['patient:create', input]), JSON.stringify(first)]);
    await legacy.destroy();
    const staff = await open('development', database);
    const seededDoctor = { ...doctor, username: 'test.doctor2' };
    await staff.get('/api/auth/accounts').expect(200, [
      seededStaff[0], seededDoctor, ...seededStaff.slice(2),
      { username: 'admin2', name: 'Admin', role: 'patient' },
      { username: 'jane.smith', name: 'Jane Smith', role: 'patient' },
      { username: 'jane.smith2', name: 'Jane Smith', role: 'patient' },
      { username: 'test.doctor', name: 'Test Doctor', role: 'patient' },
    ]);
    await login(staff, seededDoctor.username).expect(200, seededDoctor);
    await staff.post('/api/patients').send(input).expect(201, { ...first, username: 'jane.smith' });
    expect(await app.get(DataSource).query('PRAGMA foreign_key_check')).toEqual([]);
  } finally {
    if (legacy.isInitialized) await legacy.destroy();
    await app?.close();
    await rm(folder, { recursive: true, force: true });
  }
});

it('adds the case manager once to a database with a legacy staff seed receipt', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'medspread-staff-upgrade-'));
  const database = join(folder, 'staff.sqlite');
  try {
    await open('development', database);
    const db = app.get(DataSource);
    await db.query("DELETE FROM staff_member WHERE username IN ('test.case.manager', 'test.nurse')");
    await db.query("DELETE FROM mutation_receipt WHERE key = 'debug:seed-staff:case-manager'");
    await db.query("UPDATE staff_member SET job_title = 'Edited title' WHERE username = 'test.tech'");
    const before = await db.query('SELECT * FROM staff_member ORDER BY username');
    await app.close();

    const api = await open('development', database);
    const upgraded = app.get(DataSource);
    const records = await upgraded.query('SELECT * FROM staff_member ORDER BY username');
    expect(records.filter((row: { username: string }) => row.username !== 'test.case.manager')).toEqual(before);
    expect(records.filter((row: { username: string }) => row.username === 'test.case.manager')).toMatchObject([
      { name: 'Test Case Manager', job_title: 'Case Manager' },
    ]);
    await login(api, 'test.doctor').expect(200);
    await upgraded.transaction(seedDevelopmentStaff);
    expect(await upgraded.query('SELECT * FROM staff_member ORDER BY username')).toEqual(records);
    await upgraded.query("DELETE FROM staff_member WHERE username = 'test.case.manager'");
    await upgraded.transaction(seedDevelopmentStaff);
    expect(await upgraded.query('SELECT * FROM staff_member ORDER BY username')).toEqual(before);
  } finally {
    await app?.close();
    await rm(folder, { recursive: true, force: true });
  }
});
