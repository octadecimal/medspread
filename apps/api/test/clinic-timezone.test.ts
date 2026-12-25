import { randomUUID } from 'node:crypto';
import type { DayPlan, MedicationInput, ScheduleInput } from '@medspread/contracts';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdministrationEventEntity } from '../src/administrations/administration.entities';
import { GroupAttendanceEntity } from '../src/attendance/group-attendance.entity';
import { DayPlanEntity, DoseObligationEntity } from '../src/days/day.entities';
import { DaysService } from '../src/days/days.service';
import { createApp } from '../src/main';
import { AutomaticSchedules } from '../src/scheduling/automatic-schedules';
import { ScheduleProposalEntity } from '../src/scheduling/schedule-proposal.entity';
import { localTimeAt } from '../src/scheduling/schedule-time';
import { SchedulingService } from '../src/scheduling/scheduling.service';
import { staffSession } from './staff-session';

const solver = vi.hoisted(() => ({ intercept: undefined as undefined | (() => Promise<void>) }));

vi.mock('../src/scheduling/run-scheduler', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/scheduling/run-scheduler')>();
  return {
    runScheduler: async (input: ScheduleInput) => {
      await solver.intercept?.();
      return original.runScheduler(input);
    },
  };
});

vi.setConfig({ testTimeout: 60_000 });

// Auckland is 21 hours ahead of Los Angeles on these dates.
const west = 'America/Los_Angeles';
const east = 'Pacific/Auckland';
const window = { start: '08:00', end: '23:30' };
const since = '2026-01-01';
const yesterday = '2027-01-14';
const date = '2027-01-15';
const tomorrow = '2027-01-16';
// The 15th in both zones: 1 AM in Los Angeles and 10 PM in Auckland.
const sameDate = '2027-01-15T09:00:00Z';
// 7 AM on the 15th in Los Angeles, already the 16th in Auckland.
const acrossDates = '2027-01-15T15:00:00Z';

const medication: MedicationInput = {
  name: 'Fictional A', strengthForm: 'Example form', doseInstructions: 'Example directions',
  requiredCount: 2, dailyMaximum: 3, allowedWindows: [], fixedTimes: [], minIntervalMinutes: null,
  maxIntervalMinutes: null, separations: [],
};
const key = () => ({ idempotencyKey: randomUUID() });

let app: Awaited<ReturnType<typeof createApp>>;
let api: Awaited<ReturnType<typeof staffSession>>;

const database = () => app.get(DataSource).manager;
const pass = () => app.get(AutomaticSchedules).pass();
const settings = (timezone: string) => ({ timezone, medicationWindow: window });
const change = (timezone: string) => api.put('/api/clinic-settings').send(settings(timezone));
const savedZone = async () => (await api.get('/api/clinic-settings').expect(200)).body.timezone as string;

// Sessions expire when the fake clock jumps, so each jump signs in again.
async function at(instant: string | number) {
  vi.setSystemTime(new Date(instant));
  api = await staffSession(app);
}

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-14T20:00:00Z'));
  solver.intercept = undefined;
  app = await createApp(':memory:');
  await app.init();
  api = await staffSession(app);
});

afterEach(async () => {
  await app.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

let admitted = 0;
async function admit(rules: Partial<MedicationInput> = {}) {
  admitted += 1;
  const patient: { id: string } = (await api.post('/api/patients')
    .send({ password: 'test', ...key(), name: 'Fictional patient ' + admitted, medicationWindow: null }).expect(201)).body;
  const path = '/api/patients/' + patient.id;
  const medicationId: string = (await api.post('/api/medications')
    .send({ ...medication, name: 'Fictional ' + admitted, ...rules }).expect(201)).body.id;
  await api.put(path + '/regimen/' + since).send({ ...key(), expectedVersion: 1, medicationId }).expect(200);
  // The running API would see the patient now, which starts the wait for their entries to finish.
  await pass();
  return { id: patient.id, path };
}

// A patient whose schedule for the 15th the run made, with nobody touching it since.
async function scheduled(zone = west, instant = sameDate) {
  await change(zone).expect(200);
  await at(instant);
  const patient = await admit();
  await at(Date.now() + 10 * 60_000);
  await pass();
  return patient;
}

const readDay = async (path: string, on = date): Promise<DayPlan> => (await api.get(path + '/days/' + on).expect(200)).body;

async function stored(patientId: string, on = date) {
  const day = await database().findOneBy(DayPlanEntity, { patientId, date: on });
  if (!day) return null;
  const doses: { original: string | null; current: string | null }[] = await database().query(`
    SELECT dose.original_scheduled_at AS original, dose.current_planned_at AS current FROM dose_obligation dose
    JOIN day_medication med ON med.id = dose.day_medication_id WHERE med.day_id = ? ORDER BY dose.ordinal
  `, [day.id]);
  return {
    status: day.scheduleStatus, timezone: day.timezone, version: day.version, from: day.scheduleFrom,
    original: doses.map(({ original }) => original), current: doses.map(({ current }) => current),
  };
}

const rebuilt = (timezone: string, version: number) => ({
  status: 'draft', timezone, version: version + 1, from: null, original: [null, null], current: [null, null],
});

function expectInside(times: (string | null)[], timezone: string) {
  for (const time of times) {
    const local = localTimeAt(Date.parse(time!), timezone);
    expect(local >= window.start && local <= window.end).toBe(true);
  }
}

it.each([['east', west, east], ['west', east, west]])('rebuilds an untouched schedule when moving %s', async (_way, from, to) => {
  const patient = await scheduled(from);
  const before = (await stored(patient.id))!;
  expect(before.status).toBe('approved');

  await change(to).expect(200, settings(to));
  expect(await stored(patient.id)).toEqual(rebuilt(to, before.version));

  // Past the wait for a patient who had no schedule the day before.
  await at(Date.now() + 10 * 60_000);
  await pass();
  const after = (await stored(patient.id))!;
  expect(after).toMatchObject({ status: 'approved', timezone: to });
  expect(after.original).toEqual(after.current);
  expectInside(after.current, to);
});

it('keeps a date that has passed in the new zone and rebuilds the ones that have not', async () => {
  const patient = await scheduled(west, acrossDates);
  await api.post(patient.path + '/days/' + tomorrow).send(key()).expect(201);
  const passed = await stored(patient.id);
  const later = (await stored(patient.id, tomorrow))!;

  await change(east).expect(200);

  expect(await stored(patient.id)).toEqual(passed);
  expect(await stored(patient.id, tomorrow)).toEqual(rebuilt(east, later.version));
});

it('rebuilds both current dates when the new zone is still on the earlier one', async () => {
  // The run plans the 15th, then the 16th in Auckland.
  const patient = await scheduled(east);
  await at('2027-01-15T15:00:00Z');
  await pass();
  const first = (await stored(patient.id))!;
  const second = (await stored(patient.id, tomorrow))!;
  expect([first.status, second.status]).toEqual(['approved', 'approved']);

  await change(west).expect(200);

  expect(await stored(patient.id)).toEqual(rebuilt(west, first.version));
  expect(await stored(patient.id, tomorrow)).toEqual(rebuilt(west, second.version));
});

it('moves a day the run could not plan', async () => {
  await change(west).expect(200);
  await at(sameDate);
  const patient = await admit({ fixedTimes: ['06:00'] });
  await at(Date.now() + 10 * 60_000);
  await pass();
  const before = (await stored(patient.id))!;
  expect(before.status).toBe('draft');

  await change(east).expect(200);

  expect(await stored(patient.id)).toEqual(rebuilt(east, before.version));
});

async function recordOutcome(path: string) {
  const day = await readDay(path);
  await api.post('/api/doses/' + day.obligations[0]!.id + '/events')
    .send({ ...key(), expectedVersion: day.version, status: 'missed', reason: 'Fictional' }).expect(201);
}

async function recordAttendance(path: string) {
  const meeting: string = (await api.post('/api/meetings')
    .send({ name: 'Fictional group', startTime: '12:00', durationMinutes: 30 }).expect(201)).body.id;
  const day = await readDay(path);
  await api.put(path + '/days/' + date).send({
    ...key(), expectedVersion: day.version, kind: 'meeting', scope: 'today', meetingId: meeting,
  }).expect(200);
  // Attendance alone must block, so undo the other traces the edit above left.
  await database().query("DELETE FROM patient_schedule_activity WHERE action <> 'schedule-generated'");
  await database().query('UPDATE day_meeting SET overridden = 0');
  await database().query("UPDATE day_plan SET schedule_status = 'approved'");
  const [session] = (await api.get('/api/staff/groups?date=' + date).expect(200)).body;
  const [participant] = session.participants;
  await api.put('/api/staff/groups/assignments/' + participant.assignmentId + '/attendance').send({
    ...key(), sessionId: session.id, expectedDayVersion: participant.dayVersion, expectedVersion: 0, status: 'attended',
  }).expect(200);
}

async function editDay(path: string) {
  const day = await readDay(path);
  await api.put(path + '/days/' + date).send({
    ...key(), expectedVersion: day.version, kind: 'window', scope: 'today', value: { start: '09:00', end: '19:00' },
  }).expect(200);
}

// A database upgraded from before the activity log holds staff work that has no entry.
const mark = (statement: string) => async (path: string) => {
  await database().query(statement, [(await readDay(path)).id]);
};

async function overrideMeeting(path: string) {
  const meeting: string = (await api.post('/api/meetings')
    .send({ name: 'Fictional group', startTime: '12:00', durationMinutes: 30 }).expect(201)).body.id;
  const day = await readDay(path);
  await api.put(path + '/days/' + date).send({
    ...key(), expectedVersion: day.version, kind: 'meeting', scope: 'today', meetingId: meeting,
  }).expect(200);
  await database().query("DELETE FROM patient_schedule_activity WHERE action <> 'schedule-generated'");
  await mark("UPDATE day_plan SET schedule_status = 'approved' WHERE id = ?")(path);
}

const records = async () => ({
  days: await database().find(DayPlanEntity, { order: { id: 'ASC' } }),
  doses: await database().find(DoseObligationEntity, { order: { id: 'ASC' } }),
  events: await database().find(AdministrationEventEntity, { order: { id: 'ASC' } }),
  attendance: await database().find(GroupAttendanceEntity),
});

it.each([
  ['a recorded outcome', recordOutcome],
  ['a group attendance entry', recordAttendance],
  ['a staff edit', editDay],
  ['an approval with no activity entry', mark('DELETE FROM patient_schedule_activity WHERE day_id = ?')],
  ['a review to finish', mark("UPDATE day_plan SET schedule_status = 'needs-review' WHERE id = ?")],
  ['its own medication window', mark("UPDATE day_plan SET window_source = 'day' WHERE id = ?")],
  ['a medication changed for the day', mark('UPDATE day_medication SET overridden = 1 WHERE day_id = ?')],
  ['a group changed for the day', overrideMeeting],
  ['a pinned dose', mark(`UPDATE dose_obligation SET pinned_at = current_planned_at
    WHERE day_medication_id IN (SELECT id FROM day_medication WHERE day_id = ?)`)],
])('changes nothing when one plan has %s', async (_case, touch) => {
  const patient = await scheduled();
  const other = await admit();
  await at(Date.now() + 10 * 60_000);
  await pass();
  expect((await stored(other.id))!.status).toBe('approved');
  await touch(patient.path);
  const before = await records();

  const refused = await change(east).expect(409);

  expect(refused.body.message).toContain('1 patient has a plan that staff have used.');
  expect(await savedZone()).toBe(west);
  expect(await records()).toEqual(before);
});

it('counts a dose from another day received on the plan date', async () => {
  await change(west).expect(200);
  const patient = await admit();
  const earlier: DayPlan = (await api.post(patient.path + '/days/' + yesterday).send(key()).expect(201)).body;
  await at(sameDate);
  await pass();
  await at(Date.now() + 10 * 60_000);
  await pass();
  const today = (await stored(patient.id))!;
  await api.post('/api/doses/' + earlier.obligations[0]!.id + '/events').send({
    ...key(), expectedVersion: earlier.version, status: 'given', occurredAt: '2027-01-15T08:30:00Z',
    expectedReceivingDays: [{ date, version: today.version }],
  }).expect(201);

  const refused = await change(east).expect(409);

  expect(refused.body.message).toContain('1 patient has a plan');
});

it('drops the result of a pass that is solving', async () => {
  await change(west).expect(200);
  await at(sameDate);
  const patient = await admit();
  await at(Date.now() + 10 * 60_000);
  let changed = false;
  solver.intercept = async () => {
    if (changed) return;
    changed = true;
    await change(east).expect(200);
  };

  await pass();

  expect(await stored(patient.id)).toMatchObject({ status: 'draft', timezone: east, current: [null, null] });
  await pass();
  expectInside((await stored(patient.id))!.current, east);
});

it.each([
  ['before the preview finishes', (move: () => Promise<void>) => { solver.intercept = move; }],
  ['between the preview and the apply', (move: () => Promise<void>) => {
    const scheduling = app.get(SchedulingService);
    const apply = scheduling.apply.bind(scheduling);
    vi.spyOn(scheduling, 'apply').mockImplementationOnce(async (...args) => {
      await move();
      return apply(...args);
    });
  }],
])('writes nothing for a date the new zone has left %s', async (_case, intercept) => {
  await change(west).expect(200);
  await at(acrossDates);
  const patient = await admit();
  await at(Date.now() + 10 * 60_000);
  let proposals: number | undefined;
  intercept(async () => {
    solver.intercept = undefined;
    proposals = await database().count(ScheduleProposalEntity);
    await change(east).expect(200);
  });

  await pass();

  expect(await stored(patient.id)).toMatchObject({ status: 'draft', timezone: west, current: [null, null] });
  // Nothing is stored after the change either.
  expect(await database().count(ScheduleProposalEntity)).toBe(proposals);
});

it('creates no day for a date the new zone has left, when the change lands first', async () => {
  await change(west).expect(200);
  await at(acrossDates);
  const patient = await admit();
  await at(Date.now() + 10 * 60_000);
  const days = app.get(DaysService);
  const create = days.create.bind(days);
  vi.spyOn(days, 'create').mockImplementationOnce(async (...args) => {
    await change(east).expect(200);
    return create(...args);
  });

  await pass();

  expect(await stored(patient.id)).toBeNull();
});

it('can change the zone and change it back within 10 minutes', async () => {
  const patient = await scheduled();
  const first = (await stored(patient.id))!;

  await change(east).expect(200);
  await pass();
  await change(west).expect(200);
  // No time passes, so the rebuilt day is planned without another wait.
  await pass();

  const after = (await stored(patient.id))!;
  expect(after).toMatchObject({ status: 'approved', timezone: west });
  expect(after.version).toBeGreaterThan(first.version + 1);
  expectInside(after.current, west);
});
