import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DayPlan } from '@medspread/contracts';
import { DataSource, Not, In } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdministrationEventEntity } from '../src/administrations/administration.entities';
import { DayMedicationEntity, DayPlanEntity, DoseObligationEntity } from '../src/days/day.entities';
import { readSeededClinic } from '../src/database/clinic-seed';
import { createApp, launchApp } from '../src/main';
import { PatientEntity } from '../src/patients/patient.entities';
import { AutomaticSchedules } from '../src/scheduling/automatic-schedules';
import { ClinicSettingsEntity } from '../src/settings/clinic-settings.entity';
import { staffSession } from './staff-session';

vi.setConfig({ testTimeout: 120_000 });

let app: Awaited<ReturnType<typeof launchApp>> | undefined;
let directory: string | undefined;

const clock = (instant: string) => vi.setSystemTime(new Date(instant));
const database = () => app!.get(DataSource).manager;
const pass = () => app!.get(AutomaticSchedules).pass();
const RECORDER = 'Demo Recorder (fictional)';

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', '1');
  vi.stubEnv('MEDSPREAD_DEMO_MODE', '1');
  vi.useFakeTimers({ toFake: ['Date'] });
  // 2 PM on November 24, in America/Los_Angeles.
  clock('2026-11-24T22:00:00Z');
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

const patient = (name: string) => database().findOneByOrFail(PatientEntity, { name });
const storedDay = (patientId: string, date: string) => database().findOneBy(DayPlanEntity, { patientId, date });

async function doses(patientId: string, date: string) {
  const day = await storedDay(patientId, date);
  if (!day) return [];
  const medications = await database().findBy(DayMedicationEntity, { dayId: day.id });
  return database().find(DoseObligationEntity, {
    where: { dayMedicationId: In(medications.map(({ id }) => id)) }, order: { currentPlannedAt: 'ASC', id: 'ASC' },
  });
}

const events = () => database().find(AdministrationEventEntity, { order: { id: 'ASC' } });
const days = () => database().find(DayPlanEntity, { order: { id: 'ASC' } });
const allDoses = () => database().find(DoseObligationEntity, { order: { id: 'ASC' } });

it('gives a clinic seeded two days earlier a complete day with its past doses given', async () => {
  directory = await mkdtemp(join(tmpdir(), 'medspread-demo-'));
  const path = join(directory, 'demo.sqlite');
  app = await launchApp(path);
  await app.close();
  clock('2026-11-26T22:00:00Z');
  app = await launchApp(path);

  await pass();

  const demo = await patient('Demo Patient');
  expect((await storedDay(demo.id, '2026-11-26'))?.scheduleStatus).toBe('approved');
  const today = await doses(demo.id, '2026-11-26');
  const due = today.filter(({ currentPlannedAt }) => Date.parse(currentPlannedAt!) <= Date.now());
  expect(today.every(({ currentPlannedAt }) => currentPlannedAt !== null)).toBe(true);
  expect(due.length).toBeGreaterThan(0);
  expect(due.map(({ status }) => status)).toEqual(due.map(() => 'given'));
  expect(today.filter((dose) => !due.includes(dose)).every(({ status }) => status === 'pending')).toBe(true);
  const given = await database().findBy(AdministrationEventEntity, { obligationId: In(due.map(({ id }) => id)) });
  expect(given.map(({ staffDisplayName }) => staffDisplayName)).toEqual(due.map(() => RECORDER));
  expect(given.every(({ occurredAt, plannedAt }) => occurredAt === plannedAt)).toBe(true);
  // The seed had planned the next day, which is now yesterday.
  expect((await storedDay(demo.id, '2026-11-25'))?.scheduleStatus).toBe('approved');
  expect((await doses(demo.id, '2026-11-25')).map(({ status }) => status)).not.toContain('pending');
  // The late-wake patient is only left alone on the seeded day.
  const late = await patient('Devon Ramirez');
  expect((await doses(late.id, '2026-11-24')).every(({ status }) => status === 'pending')).toBe(true);
  expect((await doses(late.id, '2026-11-26')).map(({ status }) => status)).toContain('given');

  const before = [await days(), await events()];
  await pass();
  expect([await days(), await events()]).toEqual(before);

  // Time passing records the next planned doses without anyone asking.
  clock('2026-11-27T07:59:00Z');
  await pass();
  expect((await doses(demo.id, '2026-11-26')).every(({ status }) => status === 'given')).toBe(true);
  expect((await storedDay(demo.id, '2026-11-26'))?.scheduleStatus).toBe('approved');
});

it('leaves the freshly seeded clinic\'s delayed, conflict, late-wake and archived patients alone', async () => {
  app = await launchApp(':memory:');
  const snapshot = async () => ({ days: await days(), doses: await allDoses(), events: await events() });
  const seeded = await snapshot();
  const untouched: string[] = [];
  const before = new Map<string, DoseObligationEntity[][]>();
  for (const name of ['Hannah Brooks', 'Devon Ramirez', 'Avery Kim']) {
    const { id } = await patient(name);
    untouched.push(id);
    before.set(id, [await doses(id, '2026-11-23'), await doses(id, '2026-11-24')]);
  }

  await pass();

  expect(await snapshot()).toEqual(seeded);

  // Later the same day, more doses fall due.
  clock('2026-11-25T07:00:00Z');
  await pass();

  const review = seeded.days.filter(({ scheduleStatus }) => scheduleStatus === 'needs-review').map(({ id }) => id);
  expect((await days()).filter(({ scheduleStatus }) => scheduleStatus === 'needs-review').map(({ id }) => id)).toEqual(review);
  const delayed = seeded.doses.filter(({ status }) => status === 'delayed');
  expect(delayed.length).toBeGreaterThan(0);
  expect((await allDoses()).filter(({ status }) => status === 'delayed')).toEqual(delayed);
  for (const id of untouched) {
    expect([await doses(id, '2026-11-23'), await doses(id, '2026-11-24')]).toEqual(before.get(id));
  }
  expect((await events()).length).toBeGreaterThan(seeded.events.length);
});

it('records nothing for a patient the seed did not add', async () => {
  app = await launchApp(':memory:');
  const api = await staffSession(app);
  const key = () => ({ idempotencyKey: randomUUID() });
  const { id }: { id: string } = (await api.post('/api/patients')
    .send({ ...key(), password: 'test', name: 'Fictional Unseeded', medicationWindow: null }).expect(201)).body;
  const { id: medicationId }: { id: string } = (await api.post('/api/medications').send({
    name: 'Fictional X', strengthForm: 'Example', requiredCount: 2, dailyMaximum: 2,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  }).expect(201)).body;
  await api.put('/api/patients/' + id + '/regimen/2026-11-01').send({ ...key(), expectedVersion: 1, medicationId }).expect(200);
  const day: DayPlan = (await api.post('/api/patients/' + id + '/days/2026-11-24').send(key()).expect(201)).body;
  const proposal = (await api.post('/api/days/' + day.id + '/schedule-preview')
    .send({ ...key(), expectedVersion: day.version }).expect(201)).body;
  await api.post('/api/days/' + day.id + '/schedule-apply')
    .send({ ...key(), expectedVersion: day.version, proposalId: proposal.id }).expect(200);

  clock('2026-11-25T07:00:00Z');
  await pass();

  const unseeded = await doses(id, '2026-11-24');
  expect(unseeded.map(({ status }) => status)).toEqual(['pending', 'pending']);
  expect(await database().countBy(AdministrationEventEntity, { obligationId: In(unseeded.map((dose) => dose.id)) })).toBe(0);
  expect(await database().countBy(AdministrationEventEntity, {
    staffDisplayName: RECORDER, obligationId: Not(In(unseeded.map((dose) => dose.id))),
  })).toBeGreaterThan(0);
});

const statuses = async (name: string, date: string) =>
  (await doses((await patient(name)).id, date)).map(({ status }) => status);

it('leaves a non-late-wake patient\'s day from two days ago untouched', async () => {
  app = await launchApp(':memory:');
  const { id } = await patient('Demo Patient');
  const before = await doses(id, '2026-11-24');
  expect(before.map(({ status }) => status)).toContain('pending');

  clock('2026-11-26T22:00:00Z');
  await pass();

  expect(await doses(id, '2026-11-24')).toEqual(before);
});

it('leaves the late-wake patient\'s seed day untouched the next day', async () => {
  app = await launchApp(':memory:');
  const { id } = await patient('Devon Ramirez');
  const before = await doses(id, '2026-11-24');
  expect(before.map(({ status }) => status)).toContain('pending');

  clock('2026-11-25T22:00:00Z');
  await pass();

  expect(await doses(id, '2026-11-24')).toEqual(before);
});

it.each([
  ['midnight passes', '2026-11-26T07:59:00Z', async () => { clock('2026-11-26T08:01:00Z'); }],
  ['the clinic timezone changes', '2026-11-25T22:00:00Z', async () => {
    await database().update(ClinicSettingsEntity, { timezone: 'America/Los_Angeles' }, { timezone: 'Pacific/Kiritimati' });
  }],
] as const)('records by the day it is when %s during a pass', async (_label, start, change) => {
  app = await launchApp(':memory:');
  const before = await statuses('Demo Patient', '2026-11-24');
  expect(before).toContain('pending');
  clock(start);
  // The pass has read its date by now; scheduling is where the time goes.
  const scheduling = vi.spyOn(AutomaticSchedules.prototype as unknown as { schedulePatient: () => Promise<void> }, 'schedulePatient')
    .mockImplementation(change);

  await pass();

  scheduling.mockRestore();
  expect(await statuses('Demo Patient', '2026-11-24')).toEqual(before);
  // Yesterday by the new reading still has its due doses recorded.
  expect(await statuses('Demo Patient', '2026-11-25')).toContain('given');
});

it('ignores a receipt key that a client chose', async () => {
  vi.stubEnv('MEDSPREAD_SEED_DEMO', '0');
  app = await launchApp(':memory:');
  const api = await staffSession(app);
  await api.post('/api/patients')
    .send({ idempotencyKey: 'debug:seed-clinic', password: 'test', name: 'Fictional Forger', medicationWindow: null }).expect(201);

  expect(await readSeededClinic(database())).toBeNull();
});

it('records nothing with the mode off', async () => {
  vi.stubEnv('MEDSPREAD_DEMO_MODE', undefined);
  app = await launchApp(':memory:');
  clock('2026-11-25T07:00:00Z');

  await pass();

  expect(await database().countBy(AdministrationEventEntity, { staffDisplayName: RECORDER })).toBe(0);
});

it.each([
  ['production', 'production', undefined, undefined],
  ['testing mode off', 'development', undefined, undefined],
  ['a hosted origin', 'development', '1', 'https://demo.example.test'],
] as const)('refuses to start in demo mode with %s', async (_label, environment, testing, origin) => {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', testing);
  if (origin) {
    vi.stubEnv('MEDSPREAD_HOSTED_DEV_ORIGIN', origin);
    directory = await mkdtemp(join(tmpdir(), 'medspread-demo-'));
    const passwordFile = join(directory, 'password');
    await writeFile(passwordFile, 'fictional hosted test password', { mode: 0o600 });
    vi.stubEnv('MEDSPREAD_HOSTED_DEV_PASSWORD_FILE', passwordFile);
  }
  await expect(createApp(':memory:')).rejects.toThrow('MEDSPREAD_DEMO_MODE=1');
});
