import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, expect, it, vi } from 'vitest';
import { DayPlanEntity } from '../src/days/day.entities';
import { launchApp } from '../src/main';
import { PatientEntity } from '../src/patients/patient.entities';
import { AutomaticSchedules } from '../src/scheduling/automatic-schedules';
import { ScheduleProposalEntity } from '../src/scheduling/schedule-proposal.entity';
import { staffSession } from './staff-session';

let app: Awaited<ReturnType<typeof launchApp>> | undefined;
let directory: string | undefined;

async function launch(database = ':memory:', environment = 'development', testing = true) {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', testing ? '1' : undefined);
  app = await launchApp(database);
  return app.get(DataSource).manager.count(PatientEntity);
}

async function databaseFile() {
  directory = await mkdtemp(join(tmpdir(), 'medspread-launcher-'));
  return join(directory, 'medspread.sqlite');
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.useRealTimers();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('seeds an empty database so both demo accounts can sign in at once', async () => {
  expect(await launch()).toBe(14);
  const server = app!.getHttpServer();
  for (const username of ['demo', 'demo.patient']) {
    await request(server).post('/api/auth/login').send({ username, password: 'demo' }).expect(200);
  }
});

it('gives the first automatic pass the whole clinic, which changes only the intake patient', async () => {
  // 5 AM clinic time, so the medication window is still ahead and the run acts.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-26T13:00:00Z'));
  expect(await launch()).toBe(14);
  const database = app!.get(DataSource);
  const days = () => database.manager.find(DayPlanEntity, { order: { id: 'ASC' } });
  const seeded = await days();

  await app!.get(AutomaticSchedules).pass();
  // The intake patient had no schedule yesterday, so the run waits for entries to stop.
  vi.setSystemTime(Date.now() + 10 * 60_000);
  await app!.get(AutomaticSchedules).pass();

  expect(await days()).toEqual(seeded);
  const intake = await database.manager.findOneByOrFail(PatientEntity, { name: 'Caleb Washington' });
  const results = await database.manager.find(ScheduleProposalEntity);
  expect(results.map(({ result }) => result.status)).toEqual(['infeasible']);
  expect(results[0]!.dayId).toBe(seeded.find(({ patientId }) => patientId === intake.id)!.id);
});

it('leaves a database that has a patient alone', async () => {
  const database = await databaseFile();
  expect(await launch(database, 'development', false)).toBe(0);
  const api = await staffSession(app!);
  await api.post('/api/patients')
    .send({ password: 'test', name: 'Fictional Patient', medicationWindow: null, idempotencyKey: randomUUID() }).expect(201);
  await app!.close();
  expect(await launch(database)).toBe(1);
});

it.each([
  ['the opt-out', 'development', true, '0'],
  ['testing mode off', 'development', false, undefined],
  ['production', 'production', false, undefined],
] as const)('starts empty with %s', async (_label, environment, testing, seed) => {
  vi.stubEnv('MEDSPREAD_SEED_DEMO', seed);
  expect(await launch(':memory:', environment, testing)).toBe(0);
});

it('starts empty in hosted mode', async () => {
  const database = await databaseFile();
  const passwordFile = join(directory!, 'password');
  await writeFile(passwordFile, 'fictional hosted test password', { mode: 0o600 });
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', 'https://demo.example.test');
  vi.stubEnv('MEDSPREAD_HOSTED_DEV_PASSWORD_FILE', passwordFile);
  expect(await launch(database)).toBe(0);
});

it('starts with a warning and no partial data when seeding fails', async () => {
  const database = await databaseFile();
  await launch(database, 'development', false);
  const api = await staffSession(app!);
  const { body: medication }: { body: { id: string } } = await api.post('/api/medications').send({
    name: 'Diazepam', strengthForm: 'Example', requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  }).expect(201);
  await api.delete('/api/medications/' + medication.id).expect(204);
  await app!.close();

  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  expect(await launch(database)).toBe(0);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Diazepam is archived'));
  await request(app!.getHttpServer()).get('/api/health').expect(200);
});
