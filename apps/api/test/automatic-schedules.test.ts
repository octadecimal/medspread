import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DayPlan, MedicationInput, PatientActivityPage, ScheduleInput } from '@medspread/contracts';
import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PatientScheduleActivityEntity } from '../src/activity/schedule-activity';
import { DayPlanEntity, DoseObligationEntity } from '../src/days/day.entities';
import { createApp } from '../src/main';
import { DaysService } from '../src/days/days.service';
import { AutomaticSchedules } from '../src/scheduling/automatic-schedules';
import { localTimeAt } from '../src/scheduling/schedule-time';
import { ScheduleProposalEntity } from '../src/scheduling/schedule-proposal.entity';
import { SchedulingService } from '../src/scheduling/scheduling.service';
import { staffSession } from './staff-session';

const solver = vi.hoisted(() => ({
  calls: 0,
  intercept: undefined as undefined | ((input: ScheduleInput) => Promise<'search-limit' | 'error' | undefined>),
}));

vi.mock('../src/scheduling/run-scheduler', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/scheduling/run-scheduler')>();
  return {
    runScheduler: async (input: ScheduleInput) => {
      solver.calls += 1;
      const outcome = await solver.intercept?.(input);
      if (outcome === 'error') throw new Error('Fictional solver failure.');
      const computed = await original.runScheduler(input);
      return outcome === 'search-limit'
        ? { ...computed, result: { ...computed.result, status: 'search-limit' as const, assignments: [] } }
        : computed;
    },
  };
});

vi.setConfig({ testTimeout: 60_000 });

const medication: MedicationInput = {
  name: 'Fictional A', strengthForm: 'Example form', doseInstructions: 'Example directions',
  requiredCount: 2, dailyMaximum: 3, allowedWindows: [], fixedTimes: [], minIntervalMinutes: null,
  maxIntervalMinutes: null, separations: [],
};
const key = () => ({ idempotencyKey: randomUUID() });
const since = '2026-01-01';
const date = '2027-01-15';

let app: Awaited<ReturnType<typeof createApp>> | undefined;
let api: Awaited<ReturnType<typeof staffSession>>;
let directory: string | undefined;

const clock = (instant: string) => vi.setSystemTime(new Date(instant));
const database = () => app!.get(DataSource).manager;
const pass = () => app!.get(AutomaticSchedules).pass();

async function open(path = ':memory:') {
  app = await createApp(path);
  await app.init();
  api = await staffSession(app);
}

async function restart(path: string) {
  await app!.close();
  await open(path);
}

async function fileDatabase() {
  directory = await mkdtemp(join(tmpdir(), 'medspread-automatic-'));
  return join(directory, 'test.sqlite');
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.useFakeTimers({ toFake: ['Date'] });
  // 12:00 on the day before, in America/Los_Angeles.
  clock('2027-01-14T20:00:00Z');
  solver.calls = 0;
  solver.intercept = undefined;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

async function clinic(timezone = 'America/Los_Angeles', window = { start: '08:00', end: '20:00' }) {
  await api.put('/api/clinic-settings').send({ timezone, medicationWindow: window }).expect(200);
}

let admitted = 0;
async function admit(rules: Partial<MedicationInput> | null = {}, seen = true) {
  admitted += 1;
  const patient: { id: string } = (await api.post('/api/patients')
    .send({ password: 'test', ...key(), name: 'Fictional patient ' + admitted, medicationWindow: null }).expect(201)).body;
  const path = '/api/patients/' + patient.id;
  let medicationId = '';
  if (rules) {
    medicationId = (await api.post('/api/medications').send({ ...medication, name: 'Fictional ' + admitted, ...rules }).expect(201)).body.id;
    await api.put(path + '/regimen/' + since).send({ ...key(), expectedVersion: 1, medicationId }).expect(200);
  }
  // The running API would see the patient now, which starts the wait for their entries to finish.
  if (seen) await pass();
  return { id: patient.id, path, medicationId };
}

async function createDay(path: string, on = date): Promise<DayPlan> {
  return (await api.post(path + '/days/' + on).send(key()).expect(201)).body;
}

const readDay = async (path: string, on = date): Promise<DayPlan> => (await api.get(path + '/days/' + on).expect(200)).body;
const storedDay = (patientId: string, on = date) => database().findOneBy(DayPlanEntity, { patientId, date: on });
const status = async (patientId: string, on = date) => (await storedDay(patientId, on))?.scheduleStatus ?? null;
const actions = async (patientId: string) => (await database().find(PatientScheduleActivityEntity, {
  where: { patientId }, order: { recordedAt: 'ASC' },
})).map(({ action }) => action);
const plannedTimes = async () => (await database().find(DoseObligationEntity)).map(({ currentPlannedAt }) => currentPlannedAt);

async function approve(day: DayPlan) {
  const proposal = (await api.post('/api/days/' + day.id + '/schedule-preview')
    .send({ ...key(), expectedVersion: day.version }).expect(201)).body;
  return (await api.post('/api/days/' + day.id + '/schedule-apply')
    .send({ ...key(), expectedVersion: day.version, proposalId: proposal.id }).expect(200)).body as DayPlan;
}

it('generates the new clinic day just after midnight and records it as automatic', async () => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T07:59:00Z');
  await pass();
  expect(await storedDay(patient.id)).toBeNull();

  clock('2027-01-15T08:00:30Z');
  await pass();

  const day = await readDay(patient.path);
  expect(day.scheduleStatus).toBe('approved');
  expect(day.obligations.map(({ currentPlannedAt }) => currentPlannedAt)).toEqual([expect.any(String), expect.any(String)]);
  const activity: PatientActivityPage = (await api.get(patient.path + '/activity').expect(200)).body;
  expect(activity.entries.map((entry) => entry.kind === 'schedule' && entry.action)).toEqual(['schedule-generated']);
});

it('produces one schedule from two passes in a row, or two at once', async () => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T08:00:30Z');
  await Promise.all([pass(), pass()]);
  const first = await readDay(patient.path);
  await pass();

  expect(await readDay(patient.path)).toEqual(first);
  expect(await actions(patient.id)).toEqual(['schedule-generated']);
  expect(solver.calls).toBe(1);
});

const planned = async (patientId: string, on = date) => {
  const day = await storedDay(patientId, on);
  const doses: { currentPlannedAt: string | null }[] = day ? await database().query(`
    SELECT dose.current_planned_at AS currentPlannedAt FROM dose_obligation dose
    JOIN day_medication med ON med.id = dose.day_medication_id WHERE med.day_id = ?
    ORDER BY dose.current_planned_at
  `, [day.id]) : [];
  return { status: day?.scheduleStatus ?? null, from: day?.scheduleFrom ?? null,
    times: doses.map(({ currentPlannedAt }) => currentPlannedAt) };
};
// A patient admitted at the current time, after the wait for their entries to finish.
const settle = async () => {
  vi.setSystemTime(Date.now() + 10 * 60_000);
  await pass();
};

it.each([
  ['a window that opens in the skipped hour', 'America/Los_Angeles', '2027-03-14', '02:00', '2027-03-14T09:49:00Z', '2027-03-14T10:00:00Z'],
  ['a window that opens in the repeated hour', 'America/Los_Angeles', '2027-11-07', '01:00', '2027-11-07T07:49:00Z', '2027-11-07T08:00:00Z'],
  ['a window that opens at midnight', 'America/Los_Angeles', date, '00:00', '2027-01-15T08:19:00Z', '2027-01-15T08:30:00Z'],
  ['a day with no midnight', 'America/Havana', '2027-03-14', '00:00', '2027-03-14T05:19:00Z', '2027-03-14T05:30:00Z'],
])('plans %s whole before it opens and from now after', async (_case, timezone, on, start, before, after) => {
  await open();
  await clinic(timezone, { start, end: '12:00' });
  clock(before);
  const early = await admit();
  await settle();
  expect(await planned(early.id, on)).toMatchObject({ status: 'approved', from: null });

  clock(before);
  const late = await admit();
  clock(after);
  await pass();
  expect(await planned(late.id, on)).toMatchObject({ status: 'approved', from: new Date(after).toISOString() });
});

it('schedules an evening admission from now once the entries stop', async () => {
  await open();
  await clinic();
  // 7:00:30 PM in the clinic.
  clock('2027-01-16T03:00:30Z');
  api = await staffSession(app!);
  const patient = await admit({}, false);
  await pass();
  vi.setSystemTime(Date.now() + 9 * 60_000);
  await pass();
  expect(await storedDay(patient.id)).toBeNull();

  // Another ongoing change starts the wait again.
  const other = (await api.post('/api/medications').send({ ...medication, name: 'Second', requiredCount: 1 }).expect(201)).body;
  await api.put(patient.path + '/regimen/' + since).send({ ...key(), expectedVersion: 2, medicationId: other.id }).expect(200);
  await pass();
  vi.setSystemTime(Date.now() + 9 * 60_000);
  await pass();
  expect(await storedDay(patient.id)).toBeNull();

  vi.setSystemTime(Date.now() + 60_000);
  await pass();
  const day = await planned(patient.id);
  // 7:20 PM, the next whole minute after 7:19:30.
  expect(day).toMatchObject({ status: 'approved', from: '2027-01-16T03:20:00.000Z' });
  expect(day.times).toHaveLength(3);
  expect(day.times.every((time) => time! >= day.from!)).toBe(true);
});

it('leaves an evening admission that cannot fit until staff lower the count', async () => {
  await open();
  await clinic();
  clock('2027-01-16T03:00:00Z');
  api = await staffSession(app!);
  const patient = await admit({ requiredCount: 3, minIntervalMinutes: 30 });
  await settle();
  expect(await planned(patient.id)).toMatchObject({ status: 'draft', times: [null, null, null] });
  solver.calls = 0;
  // The stored failure covers every later start.
  vi.setSystemTime(Date.now() + 60_000);
  await pass();
  expect(solver.calls).toBe(0);

  const day = await readDay(patient.path);
  await api.put(patient.path + '/days/' + date).send({
    ...key(), expectedVersion: day.version, kind: 'medication', medicationId: patient.medicationId, scope: 'today',
    value: { ...medication, name: 'Fictional lower', requiredCount: 1 },
  }).expect(200);
  await settle();
  expect(await status(patient.id)).toBe('approved');
});

it('gives an admission with events and no medications a day', async () => {
  await open();
  await clinic();
  clock('2027-01-16T03:00:00Z');
  api = await staffSession(app!);
  const patient = await admit(null, false);
  const { body: { id: meetingId } } = await api.post('/api/meetings')
    .send({ name: 'Fictional group', startTime: '19:30', durationMinutes: 30 }).expect(201);
  await api.put(patient.path + '/meetings/' + since).send({ ...key(), expectedVersion: 1, meetingId }).expect(200);
  await pass();
  await settle();
  expect(await status(patient.id)).toBe('approved');
  expect((await readDay(patient.path)).meetings).toHaveLength(1);
});

it.each([
  // The window has closed, so nothing is left to plan.
  ['after the window closes', '2027-01-16T04:30:00Z', { start: '08:00', end: '20:00' }, 'draft', null],
  // Rounding 11:59:30 PM up would reach the next day, which the API refuses.
  ['in the last minute of the day', '2027-01-16T07:59:30Z', { start: '00:00', end: '23:30' }, 'draft', null],
])('does not invent slots %s', async (_case, at, window, expected) => {
  await open();
  await clinic('America/Los_Angeles', window);
  clock(new Date(Date.parse(at) - 10 * 60_000).toISOString());
  const patient = await admit();
  clock(at);
  await pass();
  expect(await planned(patient.id)).toMatchObject({ status: expected, times: [null, null] });
  const [proof] = await database().find(ScheduleProposalEntity);
  expect(proof).toMatchObject({ scheduleFrom: new Date(at).toISOString(), result: { status: 'infeasible' } });
});

it('does not stop the run for a failed preview from a later time', async () => {
  await open();
  await clinic();
  clock('2027-01-16T00:00:00Z');
  api = await staffSession(app!);
  const patient = await admit({}, false);
  const draft = await createDay(patient.path);
  const later = (await api.post('/api/days/' + draft.id + '/schedule-preview')
    .send({ ...key(), expectedVersion: draft.version, scheduleFrom: '2027-01-16T04:30:00.000Z' }).expect(201)).body;
  expect(later.result.status).toBe('infeasible');
  await pass();
  await settle();
  expect(await planned(patient.id)).toMatchObject({ status: 'approved', from: '2027-01-16T00:10:00.000Z' });
});

it('plans the whole day after an outage only for patients who had a schedule the day before', async () => {
  const path = await fileDatabase();
  await open(path);
  await clinic();
  const resident = await admit();
  clock('2027-01-15T08:00:30Z');
  await pass();
  const arrival = await admit();
  // 2:00 PM the next day, after being down since just after the previous midnight.
  clock('2027-01-16T22:00:00Z');
  await restart(path);
  await pass();
  expect(await planned(resident.id, '2027-01-16')).toMatchObject({ status: 'approved', from: null });
  expect(localTimeAt(Date.parse((await planned(resident.id, '2027-01-16')).times[0]!), 'America/Los_Angeles')).toBe('08:00');
  // A restart starts the wait again for a patient with no schedule the day before.
  expect(await storedDay(arrival.id, '2027-01-16')).toBeNull();
  await settle();
  expect(await planned(arrival.id, '2027-01-16')).toMatchObject({ status: 'approved', from: '2027-01-16T22:10:00.000Z' });
});

it('gives a patient with no medications a day', async () => {
  await open();
  await clinic();
  const patient = await admit(null);
  clock('2027-01-15T08:01:00Z');
  await pass();
  expect(await status(patient.id)).toBe('approved');
});

it('leaves approved, reviewed, recorded, outdated and archived patients alone', async () => {
  await open();
  await clinic('America/Los_Angeles', { start: '08:00', end: '20:00' });
  const approvedPatient = await admit();
  const review = await admit();
  const recorded = await admit();
  const outdated = await admit();
  const archived = await admit();
  clock('2027-01-15T08:01:00Z');
  api = await staffSession(app!);
  await approve(await createDay(approvedPatient.path));
  const reviewed = await approve(await createDay(review.path));
  await database().update(DayPlanEntity, reviewed.id, { scheduleStatus: 'needs-review' });
  const draft = await createDay(recorded.path);
  await api.post('/api/doses/' + draft.obligations[0]!.id + '/events').send({
    ...key(), expectedVersion: draft.version, status: 'missed', occurredAt: null,
    staffDisplayName: 'Fictional recorder', reason: 'Fictional check',
  }).expect(201);
  await createDay(outdated.path);
  await api.put(outdated.path + '/regimen/' + since)
    .send({ ...key(), expectedVersion: 2, medicationId: outdated.medicationId, value: { ...medication, name: 'Changed', requiredCount: 1 } })
    .expect(200);
  await api.post(archived.path + '/archive').send({ expectedVersion: 2, ...key() }).expect(200);
  const before = await database().find(DayPlanEntity, { order: { id: 'ASC' } });
  const times = await plannedTimes();
  solver.calls = 0;
  clock('2027-01-15T09:00:00Z');

  await pass();

  expect(await database().find(DayPlanEntity, { order: { id: 'ASC' } })).toEqual(before);
  expect(await plannedTimes()).toEqual(times);
  expect(solver.calls).toBe(0);
});

it('waits ten minutes after the last staff entry on a prepared draft, then keeps its pin', async () => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T08:01:00Z');
  api = await staffSession(app!);
  const draft = await createDay(patient.path);
  const pinnedAt = '2027-01-15T18:00:00.000Z';
  await api.put('/api/days/' + draft.id + '/doses/' + draft.obligations[0]!.id + '/pin')
    .send({ ...key(), expectedVersion: draft.version, pinnedAt }).expect(200);

  clock('2027-01-15T08:10:59Z');
  await pass();
  expect(await status(patient.id)).toBe('draft');

  clock('2027-01-15T08:11:00Z');
  await pass();
  const day = await readDay(patient.path);
  expect(day.scheduleStatus).toBe('approved');
  expect(day.obligations[0]).toMatchObject({ pinnedAt, currentPlannedAt: pinnedAt });
});

it('leaves a day whose pinned time has passed', async () => {
  await open();
  await clinic();
  clock('2027-01-15T20:00:00Z');
  api = await staffSession(app!);
  const patient = await admit({}, false);
  const draft = await createDay(patient.path);
  await api.put('/api/days/' + draft.id + '/doses/' + draft.obligations[0]!.id + '/pin')
    .send({ ...key(), expectedVersion: draft.version, pinnedAt: '2027-01-15T18:00:00.000Z' }).expect(200);
  await pass();
  await settle();
  expect(solver.calls).toBe(1);
  expect(await status(patient.id)).toBe('draft');
});

it('leaves a day whose fixed time has passed', async () => {
  await open();
  await clinic();
  clock('2027-01-15T20:00:00Z');
  const patient = await admit({ requiredCount: 1, fixedTimes: ['09:00'] });
  await settle();
  expect(solver.calls).toBe(1);
  expect(await planned(patient.id)).toMatchObject({ status: 'draft', times: [null] });
});

it('lets a staff edit made during the solve win', async () => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T08:01:00Z');
  api = await staffSession(app!);
  solver.intercept = async () => {
    solver.intercept = undefined;
    const day = await readDay(patient.path);
    await api.put(patient.path + '/days/' + date).send({
      ...key(), expectedVersion: day.version, kind: 'window', scope: 'today', value: { start: '09:00', end: '19:00' },
    }).expect(200);
    return undefined;
  };

  await pass();
  expect(await status(patient.id)).toBe('draft');
  expect(await plannedTimes()).toEqual([null, null]);

  clock('2027-01-15T08:11:00Z');
  await pass();
  expect(await status(patient.id)).toBe('approved');
  expect((await readDay(patient.path)).medicationWindow).toEqual({ start: '09:00', end: '19:00' });
});

it('does not apply when ongoing settings change during the solve', async () => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T08:01:00Z');
  api = await staffSession(app!);
  solver.intercept = async () => {
    solver.intercept = undefined;
    await api.put(patient.path + '/regimen/' + since).send({
      ...key(), expectedVersion: 2, medicationId: patient.medicationId, value: { ...medication, name: 'Changed', requiredCount: 1 },
    }).expect(200);
    return undefined;
  };

  await pass();

  expect(await status(patient.id)).toBe('draft');
  expect(await plannedTimes()).toEqual([null, null]);
});

it('keeps scheduling other patients when one cannot fit, and does not retry the proven day', async () => {
  const path = await fileDatabase();
  await open(path);
  await clinic();
  const impossible = await admit({ requiredCount: 3, minIntervalMinutes: 600 });
  const feasible = await admit();
  clock('2027-01-15T08:01:00Z');
  await pass();

  expect(await status(impossible.id)).toBe('draft');
  expect(await status(feasible.id)).toBe('approved');
  expect((await database().find(ScheduleProposalEntity)).map(({ result }) => result.status).toSorted())
    .toEqual(['infeasible', 'optimal']);
  solver.calls = 0;
  clock('2027-01-15T09:30:00Z');
  await pass();
  await restart(path);
  await pass();
  // The restart starts the wait again, so settle to reach the stored proof.
  await settle();
  expect(solver.calls).toBe(0);
});

it('does not retry a day with an event that has no start time that day, but ignores resume proofs', async () => {
  await open();
  await clinic('America/Los_Angeles', { start: '08:00', end: '20:00' });
  const patient = await admit();
  const { body: { id: meetingId } } = await api.post('/api/meetings')
    .send({ name: 'Fictional group', startTime: '02:30', durationMinutes: 30 }).expect(201);
  await api.put(patient.path + '/meetings/' + since).send({ ...key(), expectedVersion: 2, meetingId }).expect(200);
  await pass();
  solver.calls = 0;
  clock('2027-03-14T08:01:00Z');
  await pass();
  await pass();
  expect(solver.calls).toBe(1);
  expect((await database().find(ScheduleProposalEntity))[0]!.result.status).toBe('context-required');

  // A failure that came from a resume time says nothing about the whole day.
  const [proof] = await database().find(ScheduleProposalEntity);
  await database().update(ScheduleProposalEntity, proof!.id, { scheduleFrom: '2027-03-14T19:00:00.000Z' });
  await pass();
  expect(solver.calls).toBe(2);
});

it.each(['search-limit', 'error'] as const)('retries after %s with 5 minutes, then 15, then hourly', async (outcome) => {
  await open();
  await clinic('America/Los_Angeles', { start: '12:00', end: '20:00' });
  const failing = await admit();
  solver.intercept = (input) => Promise.resolve(input.day.medications[0]?.medicationId === failing.medicationId ? outcome : undefined);
  const feasible = await admit();
  const at = async (minutes: number) => {
    vi.setSystemTime(Date.parse('2027-01-15T08:01:00Z') + minutes * 60_000);
    await pass();
    return solver.calls;
  };

  expect(await at(0)).toBe(2);
  expect(await status(feasible.id)).toBe('approved');
  expect(await plannedTimes()).toContain(null);
  expect(await at(4)).toBe(2);
  expect(await at(5)).toBe(3);
  expect(await at(19)).toBe(3);
  expect(await at(20)).toBe(4);
  expect(await at(79)).toBe(4);
  expect(await at(80)).toBe(5);
  expect(await at(139)).toBe(5);
  expect(await at(140)).toBe(6);
});

it('ignores a stored infeasible trial preview', async () => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T08:01:00Z');
  api = await staffSession(app!);
  const draft = await createDay(patient.path);
  // 07:00 is a real slot outside the medication window, so only this trial cannot fit.
  const trial = (await api.post('/api/days/' + draft.id + '/schedule-preview').send({
    ...key(), expectedVersion: draft.version,
    overrides: { pin: { obligationId: draft.obligations[0]!.id, pinnedAt: '2027-01-15T15:00:00.000Z' } },
  }).expect(201)).body;
  expect(trial.result.status).toBe('infeasible');

  await pass();

  expect(await status(patient.id)).toBe('approved');
});

it('does not let an HTTP apply claim to be the automatic run', async () => {
  await open();
  await clinic();
  const patient = await admit();
  const day = await createDay(patient.path);
  const proposal = (await api.post('/api/days/' + day.id + '/schedule-preview')
    .send({ ...key(), expectedVersion: day.version }).expect(201)).body;
  await api.post('/api/days/' + day.id + '/schedule-apply')
    .send({ ...key(), expectedVersion: day.version, proposalId: proposal.id, origin: 'automatic' }).expect(400);
  expect(await actions(patient.id)).toEqual([]);
});

const patientStep = () => app!.get(AutomaticSchedules) as unknown as {
  schedulePatient: (patientId: string, on: string) => Promise<void>;
};

it('does not plan a date that stopped being today during the pass', async () => {
  await open();
  await clinic('UTC');
  const patient = await admit();
  clock('2027-01-15T00:10:00Z');
  api = await staffSession(app!);
  const steps = patientStep();
  const schedulePatient = steps.schedulePatient.bind(steps);
  vi.spyOn(steps, 'schedulePatient').mockImplementationOnce(async (patientId, on) => {
    await clinic('America/Los_Angeles');
    await schedulePatient(patientId, on);
  });

  await pass();

  expect(await storedDay(patient.id)).toBeNull();
});

it.each([
  ['the date stops being today', () => { clock('2027-01-16T08:00:00Z'); return Promise.resolve(); }],
  ['the ongoing settings change', async (path: string) => {
    await api.put(path + '/meetings/' + since).send({ ...key(), expectedVersion: 2, meetingId: (await api.post('/api/meetings')
      .send({ name: 'Late group', startTime: '12:00', durationMinutes: 30 }).expect(201)).body.id }).expect(200);
  }],
])('creates no day when %s just before it is written', async (_case, change) => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T15:00:00Z');
  api = await staffSession(app!);
  const days = app!.get(DaysService);
  const create = days.create.bind(days);
  vi.spyOn(days, 'create').mockImplementationOnce(async (...args) => {
    await change(patient.path);
    return create(...args);
  });

  await pass();

  expect(await storedDay(patient.id)).toBeNull();
  expect(await actions(patient.id)).toEqual([]);
});

it('leaves a draft whose timezone is not the clinic\'s', async () => {
  await open();
  await clinic();
  const patient = await admit();
  clock('2027-01-15T08:01:00Z');
  api = await staffSession(app!);
  const draft = await createDay(patient.path);
  await database().update(DayPlanEntity, draft.id, { timezone: 'America/New_York' });
  clock('2027-01-15T08:20:00Z');

  await pass();

  expect(await status(patient.id)).toBe('draft');
  expect(solver.calls).toBe(0);
});

async function failingPatient() {
  await open();
  await clinic('America/Los_Angeles', { start: '12:00', end: '20:00' });
  const patient = await admit();
  solver.intercept = () => Promise.resolve('error');
  const at = async (minutes: number) => {
    vi.setSystemTime(Date.parse('2027-01-15T08:01:00Z') + minutes * 60_000);
    await pass();
    return solver.calls;
  };
  return { patient, at };
}

it('drops a retry wait when staff change the day', async () => {
  const { patient, at } = await failingPatient();
  await at(0);
  await at(5);
  expect(await at(20)).toBe(3);
  api = await staffSession(app!);
  const day = await readDay(patient.path);
  await api.put(patient.path + '/days/' + date).send({
    ...key(), expectedVersion: day.version, kind: 'window', scope: 'today', value: { start: '13:00', end: '19:00' },
  }).expect(200);

  // Ten minutes after the edit, long before the hourly retry.
  expect(await at(31)).toBe(4);
});

it('starts the retry waits again after a conflict', async () => {
  const { at } = await failingPatient();
  await at(0);
  await at(5);
  solver.intercept = undefined;
  vi.spyOn(app!.get(SchedulingService), 'apply').mockRejectedValueOnce(new ConflictException('Fictional conflict.'));
  expect(await at(20)).toBe(3);
  solver.intercept = () => Promise.resolve('error');
  expect(await at(21)).toBe(4);
  expect(await at(26)).toBe(5);
});

it('lets a staff preview finish before a 13-patient run does', async () => {
  await open();
  await clinic();
  for (let index = 0; index < 12; index += 1) await admit();
  const other = await admit();
  clock('2027-01-15T08:01:00Z');
  api = await staffSession(app!);
  const tomorrow = await createDay(other.path, '2027-01-16');
  const order: string[] = [];
  let preview: Promise<unknown> | undefined;
  solver.intercept = () => {
    preview ??= app!.get(SchedulingService).preview(tomorrow.id, { ...key(), expectedVersion: tomorrow.version })
      .then(() => order.push('staff'));
    return Promise.resolve(undefined);
  };

  const run = pass().then(() => order.push('run'));
  await run;
  await preview;

  expect(order).toEqual(['staff', 'run']);
  expect((await database().findBy(DayPlanEntity, { date })).map(({ scheduleStatus }) => scheduleStatus))
    .toEqual(Array<string>(13).fill('approved'));
});

it('runs at startup and every minute until the app closes', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  clock('2027-01-14T20:00:00Z');
  await open();
  await clinic();
  const schedules = app!.get(AutomaticSchedules);
  const run = vi.spyOn(schedules, 'pass');
  schedules.start();
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(run).toHaveBeenCalledTimes(3);
  await app!.close();
  app = undefined;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(run).toHaveBeenCalledTimes(3);
});

it('plans each patient at the clinic times of the window', async () => {
  await open();
  await clinic('America/Los_Angeles', { start: '08:00', end: '09:00' });
  const patient = await admit();
  clock('2027-01-15T08:01:00Z');
  await pass();
  expect((await readDay(patient.path)).obligations
    .map(({ currentPlannedAt }) => localTimeAt(Date.parse(currentPlannedAt!), 'America/Los_Angeles'))).toEqual(['08:00', '09:00']);
});
