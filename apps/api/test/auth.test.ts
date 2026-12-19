import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthAccount, Patient } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import * as patientPasswords from '../src/auth/patient-password';
import { createApp } from '../src/main';
import { databaseOptions } from '../src/database/data-source';
import { PatientPasswords1795564800017 } from '../src/database/migrations/PatientPasswords';
import { StaffPasswords1795564800022 } from '../src/database/migrations/StaffPasswords';
import { rollBackTo } from './roll-back-to';
import { seedDevelopmentStaff } from '../src/database/seed-development-staff';

let app: Awaited<ReturnType<typeof createApp>>;
let passwordFolder: string | undefined;
const hostedOrigin = 'https://demo.example.invalid';
const fixturePassword = 'abcdefgh';
const doctor = { username: 'test.doctor', name: 'Test Doctor', jobTitle: 'Doctor', role: 'staff' };
const seededStaff = [
  { username: 'test.case.manager', name: 'Test Case Manager', jobTitle: 'Case Manager', role: 'staff' },
  doctor,
  { username: 'test.kitchen', name: 'Test Kitchen', jobTitle: 'Kitchen', role: 'staff' },
  { username: 'test.nurse', name: 'Test Nurse', jobTitle: 'Nurse', role: 'staff' },
  { username: 'test.tech', name: 'Test Tech', jobTitle: 'Tech', role: 'staff' },
  { username: 'test.therapist', name: 'Test Therapist', jobTitle: 'Therapist', role: 'staff' },
];

async function open(environment = 'development', database = ':memory:', hostedOrigin?: string, passwordFile?: string, adminPasswordFile?: string, hostedDebug = false) {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', undefined);
  vi.stubEnv('MEDSPREAD_HOSTED_DEBUG', hostedDebug ? '1' : undefined);
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', hostedOrigin);
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_PASSWORD_FILE', passwordFile);
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE', adminPasswordFile);
  app = await createApp(database);
  await app.init();
  return request.agent(app.getHttpServer());
}

const login = (api: ReturnType<typeof request.agent>, username: string, password = 'test') =>
  api.post('/api/auth/login').send({ username, password });
const key = () => ({ idempotencyKey: randomUUID() });
const passwordFile = async (contents: string, filename = 'password') => {
  passwordFolder ??= await mkdtemp(join(tmpdir(), 'medspread-hosted-auth-'));
  const file = join(passwordFolder, filename);
  await writeFile(file, contents, 'utf8');
  return file;
};

afterEach(async () => {
  await app?.close();
  if (passwordFolder) await rm(passwordFolder, { recursive: true, force: true });
  passwordFolder = undefined;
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
  expect(cookie).not.toMatch(/; Secure/i);
  await api.get('/api/auth/session').expect(200, doctor);
  await api.get('/api/patients').expect('Cache-Control', 'no-store').expect(200, []);
  await api.post('/api/auth/logout').set('Origin', 'https://example.invalid').expect(403);
  await api.post('/api/auth/logout').expect(204);
  await request(app.getHttpServer()).get('/api/patients').set('Cookie', cookie.split(';')[0]!).expect(401);
});

it('allows development sign-in, reads and writes on the configured HTTPS origin', async () => {
  const origin = hostedOrigin;
  const host = 'demo.example.invalid';
  const adminPassword = 'admin-fixture-pass';
  const api = await open('development', ':memory:', origin, await passwordFile(fixturePassword + '\r\n'),
    await passwordFile(adminPassword, 'admin-password'));
  await api.get('/api/auth/accounts').set('Host', host).expect(404);
  await api.get('/api/auth/accounts').set('Host', 'localhost').expect(403);
  await login(api, doctor.username).set('Host', host).set('Origin', 'http://' + host).expect(403);
  await login(api, doctor.username).set('Host', host).set('Origin', 'https://other.example.invalid').expect(403);
  await login(api, doctor.username).set('Host', 'other.example.invalid').set('X-Forwarded-Host', host)
    .set('X-Forwarded-Proto', 'https').set('Origin', origin).expect(403);
  await api.post('/api/auth/login').set('Host', host).send({ username: doctor.username }).expect(400);
  await login(api, doctor.username).set('Host', host).set('Origin', origin).expect(401);
  await login(api, 'admin', fixturePassword).set('Host', host).expect(401);
  await login(api, doctor.username, fixturePassword + ' ').set('Host', host).set('Origin', origin).expect(401);
  await login(api, 'unknown', fixturePassword).set('Host', host).set('Origin', origin).expect(401);
  const signedIn = await login(api, doctor.username, fixturePassword).set('Host', host).set('Origin', origin).expect(200, doctor);
  const cookie = signedIn.get('Set-Cookie')![0]!;
  expect(cookie).toMatch(/; HttpOnly/i);
  expect(cookie).toMatch(/; SameSite=Strict/i);
  expect(cookie).toMatch(/; Secure/i);
  const session = cookie.split(';')[0]!;
  await api.get('/api/auth/accounts').set('Host', host).set('Cookie', session).expect(404);
  await api.get('/api/auth/session').set('Host', host).set('Cookie', session).expect(200, doctor);
  await api.get('/api/auth/session').set('Host', 'other.example.invalid').set('Cookie', session).expect(403);
  await api.get('/api/patients').set('Host', host).set('Cookie', session).expect(200, []);
  const patient = { ...key(), name: 'Jane Example', medicationWindow: null, password: 'patient-fixture-pass' };
  await api.post('/api/patients').set('Host', host).set('Origin', 'https://other.example.invalid')
    .set('Cookie', session).send(patient).expect(403);
  await api.post('/api/patients').set('Host', 'other.example.invalid').set('Origin', origin)
    .set('Cookie', session).send(patient).expect(403);
  const { body: { username } } = await api.post('/api/patients').set('Host', host).set('Origin', origin).set('Cookie', session)
    .send(patient).expect(201);
  expect(username).toBe('janee');
  const identity = { username, name: patient.name, role: 'patient' };
  const signedInPatient = await login(api, username, patient.password).set('Host', host).set('Origin', origin).expect(200, identity);
  const patientCookie = signedInPatient.get('Set-Cookie')![0]!;
  expect(patientCookie).toMatch(/; HttpOnly; SameSite=Strict; Secure/i);
  const patientSession = patientCookie.split(';')[0]!;
  const verify = vi.spyOn(patientPasswords, 'verifyPatientPassword');
  await login(api, 'unknown', fixturePassword).set('Host', host).set('Origin', origin).expect(401);
  expect(verify).toHaveBeenCalledTimes(1);
  await login(api, doctor.username, 'wrong').set('Host', host).set('Origin', origin).expect(401);
  expect(verify).toHaveBeenCalledTimes(2);
  for (const invalidPassword of [fixturePassword, adminPassword, 'test', 'wrong']) {
    await login(api, username, invalidPassword).set('Host', host).set('Origin', origin).expect(401);
  }
  expect(verify).toHaveBeenCalledTimes(6);
  verify.mockRestore();
  await api.get('/api/auth/session').set('Host', host).set('Cookie', patientSession).expect(200, identity);
  await api.get('/api/auth/accounts').set('Host', host).set('Cookie', patientSession).expect(404);
  await api.get('/api/patients').set('Host', host).set('Cookie', patientSession).expect(403);
  const signedOut = await api.post('/api/auth/logout').set('Host', host).set('Cookie', session).expect(204);
  expect(signedOut.get('Set-Cookie')![0]).toMatch(/Max-Age=0.*; Secure/i);
  await api.get('/api/patients').set('Host', host).set('Cookie', session).expect(401);
});

it('provisions one persistent hosted admin that can sign in only with its own password', async () => {
  const host = 'demo.example.invalid';
  const adminPassword = '12345678';
  const demoFile = await passwordFile(fixturePassword);
  const adminFile = await passwordFile(adminPassword + '\n', 'admin-password');
  const database = join(passwordFolder!, 'auth.sqlite');
  const api = await open('development', database, hostedOrigin, demoFile, adminFile);
  await login(api, 'admin', fixturePassword).set('Host', host).expect(401);
  await login(api, 'admin').set('Host', host).expect(401);
  await login(api, '_hosted_admin', fixturePassword).set('Host', host).expect(401);
  await login(api, doctor.username, adminPassword).set('Host', host).expect(401);
  await login(api, doctor.username, fixturePassword).set('Host', host).expect(200, doctor);
  const signedIn = await login(api, 'admin', adminPassword).set('Host', host).expect(200, {
    username: 'admin', name: 'Admin', role: 'staff', jobTitle: 'Administrator',
  });
  const cookie = signedIn.get('Set-Cookie')![0]!.split(';')[0]!;
  await api.get('/api/auth/session').set('Host', host).set('Cookie', cookie).expect(200, signedIn.body);
  await api.get('/api/patients').set('Host', host).set('Cookie', cookie).expect(200, []);
  const adminRows = () => app.get(DataSource).query("SELECT id FROM staff_member WHERE name = 'Admin' AND job_title = 'Administrator'");
  const first = await adminRows();
  expect(first).toHaveLength(1);
  await app.close();
  const restarted = await open('development', database, hostedOrigin, demoFile, adminFile);
  expect(await adminRows()).toEqual(first);
  await login(restarted, 'admin', adminPassword).set('Host', host).expect(200);
  await app.close();
  const local = await open('development', database);
  await local.get('/api/auth/accounts').expect(200, seededStaff);
  await login(local, 'admin').expect(401);
  await login(local, '_hosted_admin').expect(401);
});

it.each(['same file', 'same password'])('rejects an admin credential with the %s as the hosted demo', async (mode) => {
  const demoFile = await passwordFile(fixturePassword);
  const adminFile = mode === 'same file' ? demoFile : await passwordFile(fixturePassword + '\n', 'admin-password');
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', hostedOrigin);
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_PASSWORD_FILE', demoFile);
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE', adminFile);
  expect(() => AppModule.forDatabase(':memory:')).toThrow('MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE');
});

it.each([['missing', undefined], ['empty', ''], ['too short', fixturePassword.slice(1)], ['multiple lines', fixturePassword + '\n' + fixturePassword]])
('rejects a %s hosted password at startup', async (_case, contents) => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', hostedOrigin);
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_PASSWORD_FILE', contents === undefined ? undefined : await passwordFile(contents));
  expect(() => AppModule.forDatabase(':memory:')).toThrow('MEDSPREAD_HOSTED_DEV_PASSWORD_FILE');
});

it.each(['', 'http://demo.example.invalid', 'https://demo.example.invalid/path', 'https://demo.example.invalid/',
  'https://user@demo.example.invalid', 'https://demo.example.invalid?query', 'https://demo.example.invalid#fragment'])
('rejects an invalid hosted development origin at startup (%j)', (origin) => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', origin);
  expect(() => AppModule.forDatabase(':memory:')).toThrow('MEDSPREAD_HOSTED_DEV_ORIGIN');
});

it('lists active accounts and keeps unique patient usernames stable through edits and archival', async () => {
  const staff = await open();
  await staff.get('/api/auth/accounts').expect(200, seededStaff);
  await login(staff, doctor.username).expect(200);
  const add = async (name: string): Promise<Patient> => (await staff.post('/api/patients')
    .send({ password: 'test', ...key(), name, medicationWindow: null }).expect(201)).body;
  const jane = await add('Jane Smith');
  const duplicate = await add('Jane Smith');
  const reserved = await add('Admin');
  expect([jane.username, duplicate.username, reserved.username]).toEqual(['janes', 'janes2', 'admin2']);
  await staff.get('/api/auth/accounts').expect(200, [
    ...seededStaff,
    { username: 'admin2', name: 'Admin', role: 'patient', requiresPassword: true },
    { username: 'janes', name: 'Jane Smith', role: 'patient', requiresPassword: true },
    { username: 'janes2', name: 'Jane Smith', role: 'patient', requiresPassword: true },
  ]);
  const patient = request.agent(app.getHttpServer());
  await login(patient, jane.username).expect(200, { username: 'janes', name: 'Jane Smith', role: 'patient' });
  await patient.get('/api/patients').expect(403);
  await patient.get('/api/patient-day-summaries?date=2026-11-24').expect(403);
  await patient.get('/api/patient-day-summaries?date=2026-11-24&patientId=' + jane.id).expect(403);
  await patient.get('/api/patients/' + jane.id).expect(403);
  await patient.put('/api/patients/' + jane.id).send({}).expect(403);
  const path = '/api/patients/' + jane.id;
  await staff.put(path).send({ ...key(), expectedVersion: 1, name: 'New name', medicationWindow: null }).expect(200)
    .expect(({ body }) => expect(body.username).toBe('janes'));
  await patient.get('/api/auth/session').expect(200, { username: 'janes', name: 'New name', role: 'patient' });
  await staff.post(path + '/archive').send({ ...key(), expectedVersion: 2 }).expect(200);
  expect((await patient.get('/api/auth/session').expect(200)).body).toBeNull();
  await login(patient, jane.username).expect(401);
  expect((await staff.get('/api/auth/accounts').expect(200)).body.map((account: AuthAccount) => account.username))
    .toEqual([...seededStaff.map(({ username }) => username), 'admin2', 'janes2']);
  expect((await add('Jane Smith')).username).toBe('janes3');
  expect((await add('李 雷')).username).toBe('李雷');
  expect((await add('Jean-Luc Martin')).username).toBe('jeanlucm');
  expect((await add('Anne-Marie')).username).toBe('annemarie');
  expect((await add("D'Arcy Smith")).username).toBe('darcys');
  expect((await add('Dylan O’Connor')).username).toBe('dylano');
  expect((await add('✨')).username).toBe('patient');
});

it('creates protected patient credentials without retaining passwords in receipts', async () => {
  const staff = await open();
  await login(staff, doctor.username).expect(200);
  const input = { ...key(), name: 'Dylan Heyes', medicationWindow: null, password: 'fictional-secret' };
  const create = (body: object) => staff.post('/api/patients').send(body);
  await create({ ...input, password: undefined }).expect(400);
  const { body: patient } = await create(input).expect(201);
  expect(patient).toEqual({
    id: expect.any(String), name: input.name, username: 'dylanh', medicationWindow: null, version: 1, archivedAt: null,
  });
  await create(input).expect(201, patient);
  await create({ ...input, password: 'different' }).expect(409);
  const db = app.get(DataSource);
  const [{ password_hash: hash }] = await db.query('SELECT password_hash FROM patient WHERE id = ?', [patient.id]);
  expect(hash).toEqual(expect.any(String));
  expect(hash).not.toContain(input.password);
  await rollBackTo(db, PatientPasswords1795564800017.name);
  await expect(db.undoLastMigration()).rejects.toThrow('Patient passwords cannot be represented');
  await db.runMigrations();
  const receipts = JSON.stringify(await db.query('SELECT * FROM mutation_receipt WHERE key = ?', [input.idempotencyKey]));
  expect(receipts).not.toContain(input.password);
  expect(receipts).not.toContain(hash);
  await staff.get('/api/patients/' + patient.id).expect(200, patient);
  expect((await staff.get('/api/auth/accounts').expect(200)).body).toContainEqual({
    name: input.name, username: patient.username, role: 'patient', requiresPassword: true,
  });
  const signedIn = request.agent(app.getHttpServer());
  await login(signedIn, patient.username).expect(401);
  await signedIn.post('/api/auth/login').send({ username: patient.username, password: input.password })
    .expect(200, { username: patient.username, name: input.name, role: 'patient' });

  const custom = { ...input, ...key(), username: ' Test.Doctor ' };
  await create(custom).expect(400).expect(({ body }) =>
    expect(body.errors).toContainEqual({ field: 'username', message: 'This username is already taken.' }));
  await create({ ...custom, username: 'admin' }).expect(400);
  await create({ ...custom, username: ' Care.Dylan ' }).expect(201)
    .expect(({ body }) => expect(body.username).toBe('care.dylan'));
});

it('keeps development seeding, account discovery and login disabled in production', async () => {
  const api = await open('production', ':memory:', 'https://demo.example.invalid');
  expect(await app.get(DataSource).query('SELECT username FROM staff_member')).toEqual([]);
  await api.get('/api/auth/accounts').expect(404);
  await login(api, doctor.username).expect(404);
  await login(api, doctor.username).set('Host', 'demo.example.invalid').set('Origin', 'https://demo.example.invalid').expect(404);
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

it('restricts hosted database debug tools to the opted-in admin and restores access after reset', async () => {
  const host = 'demo.example.invalid';
  const demoFile = await passwordFile(fixturePassword);
  const adminPassword = 'admin-fixture-pass';
  const adminFile = await passwordFile(adminPassword, 'admin-password');
  const disabled = await open('development', ':memory:', hostedOrigin, demoFile, adminFile);
  const disabledCookie = (await login(disabled, 'admin', adminPassword).set('Host', host).expect(200)).get('Set-Cookie')![0]!.split(';')[0]!;
  await disabled.get('/api/debug/notifications/recipients').set('Host', host).set('Cookie', disabledCookie).expect(200);
  await disabled.post('/api/debug/seed-clinic').set('Host', host).set('Cookie', disabledCookie).expect(404);
  await app.close();
  const api = await open('development', ':memory:', hostedOrigin, demoFile, adminFile, true);
  const staffCookie = (await login(api, doctor.username, fixturePassword).set('Host', host).expect(200)).get('Set-Cookie')![0]!.split(';')[0]!;
  const adminCookie = (await login(api, 'admin', adminPassword).set('Host', host).expect(200)).get('Set-Cookie')![0]!.split(';')[0]!;
  await api.get('/api/runtime-config').set('Host', host).set('Cookie', staffCookie).expect(200)
    .expect({ allowFutureAdministrations: false, debugTools: false, hostedDebug: false });
  await api.get('/api/runtime-config').set('Host', host).set('Cookie', adminCookie).expect(200)
    .expect({ allowFutureAdministrations: false, debugTools: true, hostedDebug: true });
  await api.post('/api/debug/seed-clinic').set('Host', host).set('Cookie', staffCookie).expect(403);
  await api.post('/api/debug/seed-clinic').set('Host', host).set('Cookie', adminCookie).expect(204);
  await login(api, 'elena.alvarez', 'test').set('Host', host).expect(401);
  await login(api, 'elena.alvarez', fixturePassword).set('Host', host).expect(200, { username: 'elena.alvarez', name: 'Elena Alvarez', role: 'patient' });
  const demoStaffCookie = (await login(api, 'demo', 'demo').set('Host', host).expect(200, {
    username: 'demo', name: 'Demo Staff', jobTitle: 'Doctor', role: 'staff',
  })).get('Set-Cookie')![0]!.split(';')[0]!;
  await api.post('/api/debug/seed-clinic').set('Host', host).set('Cookie', demoStaffCookie).expect(403);
  await login(api, 'demo.patient', 'demo').set('Host', host).expect(200, {
    username: 'demo.patient', name: 'Demo Patient', role: 'patient',
  });
  await api.get('/api/debug/notifications/recipients').set('Host', host).set('Cookie', staffCookie).expect(403);
  await api.get('/api/debug/notifications/recipients?role=staff').set('Host', host).set('Cookie', adminCookie).expect(200)
    .expect(({ body }) => expect(body).toContainEqual(expect.objectContaining({ username: 'admin', name: 'Admin' })));
  await api.delete('/api/debug/database').set('Host', host).set('Cookie', adminCookie).expect(204);
  await api.get('/api/patients').set('Host', host).set('Cookie', adminCookie).expect(401);
  await api.get('/api/patients').set('Host', host).set('Cookie', staffCookie).expect(401);
  await login(api, 'admin', adminPassword).set('Host', host).expect(200);
});

it('requires hosted configuration and a separate admin credential for hosted debug', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_HOSTED_DEBUG', '1');
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', undefined);
  expect(() => AppModule.forDatabase(':memory:')).toThrow('MEDSPREAD_HOSTED_DEBUG');
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', hostedOrigin);
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_PASSWORD_FILE', await passwordFile(fixturePassword));
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE', undefined);
  expect(() => AppModule.forDatabase(':memory:')).toThrow('MEDSPREAD_HOSTED_DEBUG');
});

it('changes a patient password, keeping only the current session and its notification device', async () => {
  const staff = await open();
  await login(staff, doctor.username).expect(200);
  const { body: { id, username } } = await staff.post('/api/patients')
    .send({ ...key(), name: 'Password Patient', password: 'patient-before', medicationWindow: null }).expect(201);
  const current = request.agent(app.getHttpServer());
  const other = request.agent(app.getHttpServer());
  const password = { currentPassword: 'patient-before', newPassword: 'patient-after' };
  await current.put('/api/auth/password').send(password).expect(401);
  await login(current, username, password.currentPassword).expect(200);
  await login(other, username, password.currentPassword).expect(200);
  await current.post('/api/me/notifications/device').send({ token: 'current-device' }).expect(204);
  await other.post('/api/me/notifications/device').send({ token: 'other-device' }).expect(204);
  const db = app.get(DataSource);
  await db.query('INSERT INTO notification_device (token, patient_id, session_key) VALUES (?, ?, ?)', ['previous-process-device', id, 'previous-session']);
  await current.get('/api/auth/password/accounts').expect(403);
  await current.put('/api/auth/password/reset').send({ username, newPassword: password.newPassword }).expect(403);
  await current.put('/api/auth/password').set('Origin', 'https://example.invalid').send(password).expect(403);
  await current.put('/api/auth/password').send({ ...password, currentPassword: 'wrong' }).expect(400);
  await current.put('/api/auth/password').send({ ...password, newPassword: 'short' }).expect(400);
  await current.put('/api/auth/password').send({ ...password, newPassword: 'x'.repeat(1025) }).expect(400);
  await current.put('/api/auth/password').send({ ...password, username: doctor.username }).expect(400);
  await other.get('/api/me/notifications').expect(200);
  await current.put('/api/auth/password').send(password).expect(204);
  await current.get('/api/me/notifications').expect(200);
  await other.get('/api/me/notifications').expect(401);
  expect(await db.query('SELECT token FROM notification_device')).toEqual([{ token: 'current-device' }]);
  await login(other, username, password.currentPassword).expect(401);
  await login(other, username, password.newPassword).expect(200);
});

it('requires a typed local password for staff after they change it without exposing hashes', async () => {
  const staff = await open();
  const another = request.agent(app.getHttpServer());
  await login(staff, doctor.username).expect(200);
  await login(another, doctor.username).expect(200);
  await staff.put('/api/auth/password').send({ currentPassword: 'test', newPassword: 'staff-after' }).expect(204);
  await staff.get('/api/auth/session').expect(200, doctor);
  await another.get('/api/patients').expect(401);
  await login(another, doctor.username).expect(401);
  await login(another, doctor.username, 'staff-after').expect(200, doctor);
  await another.get('/api/auth/accounts').expect(200,
    seededStaff.map((account) => account === doctor ? { ...doctor, requiresPassword: true } : account));
  await staff.get('/api/staff').expect(200).expect(({ body }) => expect(body).toContainEqual({
    id: expect.any(String), username: doctor.username, name: doctor.name, jobTitle: doctor.jobTitle,
  }));
  const db = app.get(DataSource);
  await rollBackTo(db, StaffPasswords1795564800022.name);
  await expect(db.undoLastMigration()).rejects.toThrow('Staff passwords cannot be represented');
});

it('lets only the hosted admin reset active accounts and persists its own rotated password across restart', async () => {
  const host = 'demo.example.invalid';
  const adminBefore = 'admin-before';
  const demoFile = await passwordFile(fixturePassword);
  const adminFile = await passwordFile(adminBefore, 'admin-password');
  const database = join(passwordFolder!, 'rotation.sqlite');
  const api = await open('development', database, hostedOrigin, demoFile, adminFile);
  const cookie = async (username: string, password: string) =>
    (await login(api, username, password).set('Host', host).expect(200)).get('Set-Cookie')![0]!.split(';')[0]!;
  const staffCookie = await cookie(doctor.username, fixturePassword);
  const adminCookie = await cookie('admin', adminBefore);
  const addPatient = async (name: string) => (await api.post('/api/patients').set('Host', host).set('Cookie', staffCookie)
    .send({ ...key(), name, password: 'patient-before', medicationWindow: null }).expect(201)).body as Patient;
  const patient = await addPatient('Patient Account');
  const archived = await addPatient('Archived Account');
  await api.post('/api/patients/' + archived.id + '/archive').set('Host', host).set('Cookie', staffCookie)
    .send({ ...key(), expectedVersion: archived.version }).expect(200);
  const patientCookie = await cookie(patient.username, 'patient-before');
  await api.post('/api/me/notifications/device').set('Host', host).set('Cookie', patientCookie).send({ token: 'reset-device' }).expect(204);
  const accounts = '/api/auth/password/accounts';
  const list = (session: string) => api.get(accounts).set('Host', host).set('Cookie', session);
  await api.get(accounts).set('Host', host).expect(401);
  await list(staffCookie).expect(403);
  await list(patientCookie).expect(403);
  await list(adminCookie).expect('Cache-Control', 'no-store').expect(200,
    [...seededStaff, { username: patient.username, name: patient.name, role: 'patient' }]);
  const reset = (session: string, username: string, newPassword = 'replacement-password') =>
    api.put('/api/auth/password/reset').set('Host', host).set('Cookie', session).send({ username, newPassword });
  await reset(staffCookie, patient.username).expect(403);
  await reset(adminCookie, patient.username, 'short').expect(400);
  await reset(adminCookie, archived.username).expect(404);
  await reset(adminCookie, 'admin').expect(400);
  await reset(adminCookie, '_hosted_admin').expect(404);
  await reset(adminCookie, doctor.username).expect(204);
  await reset(adminCookie, patient.username).expect(204);
  await api.get('/api/patients').set('Host', host).set('Cookie', staffCookie).expect(401);
  await api.get('/api/me/notifications').set('Host', host).set('Cookie', patientCookie).expect(401);
  expect(await app.get(DataSource).query('SELECT token FROM notification_device')).toEqual([]);
  await api.get('/api/patients').set('Host', host).set('Cookie', adminCookie).expect(200);
  await login(api, doctor.username, fixturePassword).set('Host', host).expect(401);
  await login(api, patient.username, 'patient-before').set('Host', host).expect(401);
  await login(api, doctor.username, 'replacement-password').set('Host', host).expect(200);
  await login(api, patient.username, 'replacement-password').set('Host', host).expect(200);
  await api.put('/api/auth/password').set('Host', host).set('Cookie', adminCookie)
    .send({ currentPassword: adminBefore, newPassword: 'admin-after' }).expect(204);
  await list(adminCookie).expect(200);
  await app.close();
  const restarted = await open('development', database, hostedOrigin, demoFile, adminFile);
  await login(restarted, 'admin', adminBefore).set('Host', host).expect(401);
  await login(restarted, 'admin', 'admin-after').set('Host', host).expect(200);
  await login(restarted, doctor.username, 'replacement-password').set('Host', host).expect(200);
  await app.close();
  const local = await open('development', database);
  await login(local, 'admin', 'admin-after').expect(401);
});

it('rejects sign-in when the password changes during credential verification', async () => {
  const staff = await open();
  await login(staff, doctor.username).expect(200);
  const { body: { username } } = await staff.post('/api/patients')
    .send({ ...key(), name: 'Concurrent Sign In', password: 'password-before', medicationWindow: null }).expect(201);
  const patient = request.agent(app.getHttpServer());
  await login(patient, username, 'password-before').expect(200);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const verify = patientPasswords.verifyPatientPassword;
  const intercepted = vi.spyOn(patientPasswords, 'verifyPatientPassword').mockImplementationOnce(async (...args) => {
    started.resolve();
    await resume.promise;
    return verify(...args);
  });
  const signingIn = login(request.agent(app.getHttpServer()), username, 'password-before').then((response) => response);
  try {
    await started.promise;
    await patient.put('/api/auth/password').send({ currentPassword: 'password-before', newPassword: 'password-after' }).expect(204);
  } finally {
    resume.resolve();
    await signingIn;
    intercepted.mockRestore();
  }
  const response = await signingIn;
  expect(response.status).toBe(401);
  expect(response.get('Set-Cookie')).toBeUndefined();
});
