import { createHash, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { DayEditResult, DayPlan, Medication, MedicationInput, ScheduleProposal, SchedulePreviewInput } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OptionalAdministrationDetails1795564800004 } from '../src/database/migrations/OptionalAdministrationDetails';
import { ZeroRequiredMedicationCount1795564800005 } from '../src/database/migrations/ZeroRequiredMedicationCount';
import { seedDevelopmentStaff } from '../src/database/seed-development-staff';
import { DaysService, findDay, readScheduleDay } from '../src/days/days.service';
import { createApp } from '../src/main';
import { omitSnapshotsFromLegacyFixture, rollBackTo } from './roll-back-to';
import { staffSession } from './staff-session';
import { ScheduleActuals } from '../src/scheduling/schedule-actuals';
import { windowOpening } from '../src/scheduling/schedule-time';
import { SchedulingService } from '../src/scheduling/scheduling.service';

const medicationInput: MedicationInput = {
  name: 'Fictional A', strengthForm: 'Example form', doseInstructions: 'Example directions',
  requiredCount: 2, dailyMaximum: 3, allowedWindows: [], fixedTimes: [], minIntervalMinutes: null,
  maxIntervalMinutes: null, separations: [],
};
const key = () => ({ idempotencyKey: randomUUID() });
const write = (expectedVersion: number) => ({ ...key(), expectedVersion });
const date = '2099-01-02';
const url = (day: DayPlan) => '/api/days/' + day.id;
let app: Awaited<ReturnType<typeof createApp>>;
let api: Awaited<ReturnType<typeof staffSession>>;

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  app = await createApp(':memory:');
  await app.init();
  api = await staffSession(app);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await app.close();
});

async function setup(
  medications: MedicationInput[] = [medicationInput],
  window = { start: '08:00', end: '10:00' },
  regimenDate = date,
  regimenStartAt?: string,
) {
  await api.put('/api/clinic-settings').send({ timezone: 'UTC', medicationWindow: window }).expect(200);
  const patient = (await api.post('/api/patients').send({ password: 'test', ...key(), name: 'Fictional patient', medicationWindow: null }).expect(201)).body;
  const path = '/api/patients/' + patient.id;
  for (const [index, rules] of medications.entries()) {
    const medication = (await api.post('/api/medications').send(rules).expect(201)).body;
    await api.put(path + '/regimen/' + regimenDate).send({ ...write(index + 1), medicationId: medication.id, regimenStartAt }).expect(200);
  }
  const day: DayPlan = (await api.post(path + '/days/' + date).send(key()).expect(201)).body;
  return { day, path };
}

async function preview(day: DayPlan, input: SchedulePreviewInput = write(day.version)): Promise<ScheduleProposal> {
  return (await api.post(url(day) + '/schedule-preview').send(input).expect(201)).body;
}

async function approve(day: DayPlan): Promise<DayPlan> {
  const proposal = await preview(day);
  const approved: DayPlan = (await api.post(url(day) + '/schedule-apply')
    .send({ ...write(day.version), proposalId: proposal.id }).expect(200)).body;
  expect(approved.scheduleStatus).toBe('approved');
  return approved;
}

async function withWhatIfMeeting() {
  const { day, path } = await setup(undefined, { start: '08:00', end: '12:00' });
  const rules = { name: 'Demo group', startTime: '09:00', durationMinutes: 30 };
  const { body: { id: meetingId } } = await api.post('/api/meetings').send(rules).expect(201);
  const { body: assigned }: { body: DayPlan } = await api.put(path + '/days/' + date)
    .send({ ...write(day.version), kind: 'meeting', scope: 'future', meetingId, expectedPatientVersion: day.patientVersion })
    .expect(200);
  return { day: await approve(assigned), path, rules };
}

it('previews a resume, group move, and dose pin without touching the day, then commits the reviewed changes together', async () => {
  const { day, path, rules } = await withWhatIfMeeting();
  const [meeting] = day.meetings;
  const dose = day.obligations[0]!;
  const proposal = await preview(day, {
    ...write(day.version), scheduleFrom: date + 'T08:45:00Z',
    overrides: {
      meeting: { assignmentId: meeting!.id, startTime: '10:00' },
      pin: { obligationId: dose.id, pinnedAt: date + 'T10:30:00+01:00' },
    },
  });
  expect(proposal.result.assignments).toContainEqual(expect.objectContaining({
    obligationId: dose.id, scheduledAt: date + 'T09:30:00.000Z', previousAt: dose.currentPlannedAt,
  }));
  await api.get(url(day)).expect(200, day);
  const apply = { ...write(day.version), proposalId: proposal.id };
  const { body: updated }: { body: DayPlan } = await api.post(url(day) + '/schedule-apply').send(apply).expect(200);
  expect(updated).toMatchObject({
    version: day.version + 1, patientVersion: day.patientVersion, scheduleFrom: date + 'T08:45:00.000Z',
    meetings: [{ ...meeting, source: 'day', rules: { ...rules, startTime: '10:00' } }],
  });
  expect(updated.obligations.find(({ id }) => id === dose.id)).toMatchObject({
    pinnedAt: date + 'T09:30:00.000Z', currentPlannedAt: date + 'T09:30:00.000Z', originalScheduledAt: dose.originalScheduledAt,
  });
  await api.post(url(day) + '/schedule-apply').send(apply).expect(200, updated);
  await api.get(path + '/meetings/' + date).expect(200)
    .expect(({ body }) => expect(body.meetings[0].rules).toEqual(rules));
});

it('explains conflicting edits without saving any and rejects a feasible preview after the day changes', async () => {
  const { day, path } = await withWhatIfMeeting();
  const pin = { obligationId: day.obligations[0]!.id, pinnedAt: date + 'T10:00:00Z' };
  const meeting = { assignmentId: day.meetings[0]!.id, startTime: '10:00' };
  const proposal = await preview(day, { ...write(day.version), overrides: { meeting, pin } });
  expect(proposal.result).toMatchObject({
    status: 'infeasible', unresolved: expect.arrayContaining([pin.obligationId]),
    conflicts: expect.arrayContaining([expect.objectContaining({ ruleId: 'meeting' })]),
  });
  await api.post(url(day) + '/schedule-apply').send({ ...write(day.version), proposalId: proposal.id }).expect(409);
  await api.get(url(day)).expect(200, day);

  const good = await preview(day, { ...write(day.version), overrides: { pin } });
  const { body: { scheduleTimingChanged, ...updated } }: { body: DayEditResult } = await api.put(path + '/days/' + date).send({
    ...write(day.version), kind: 'window', value: { start: '08:00', end: '11:30' },
  }).expect(200);
  expect(scheduleTimingChanged).toBe(true);
  await api.post(url(day) + '/schedule-apply').send({ ...write(day.version), proposalId: good.id }).expect(409);
  await api.get(url(day)).expect(200, updated);
});

it('rejects out-of-day pins and rolls back a combined apply when its final write fails', async () => {
  const { day } = await withWhatIfMeeting();
  const obligationId = day.obligations[0]!.id;
  const overrides = {
    meeting: { assignmentId: day.meetings[0]!.id, startTime: '10:00' },
    pin: { obligationId, pinnedAt: date + 'T09:30:00Z' },
  };
  await api.post(url(day) + '/schedule-preview').send({
    ...write(day.version), overrides: { ...overrides, pin: { obligationId, pinnedAt: '2099-01-01T09:30:00Z' } },
  }).expect(400);
  const proposal = await preview(day, { ...write(day.version), overrides });
  expect(proposal.result.status).toBe('optimal');
  const apply = { ...write(day.version), proposalId: proposal.id };
  const database = app.get(DataSource);
  await database.query(`CREATE TRIGGER fail_proposal_apply BEFORE UPDATE ON day_plan
    BEGIN SELECT RAISE(ABORT, 'Test apply failure'); END`);
  app.useLogger(false);
  await api.post(url(day) + '/schedule-apply').send(apply).expect(500);
  await api.get(url(day)).expect(200, day);
  await database.query('DROP TRIGGER fail_proposal_apply');
  await api.post(url(day) + '/schedule-apply').send(apply).expect(200);
});

it('preserves approval for display-only edits and identifies changes to schedule timing', async () => {
  const { day, path } = await setup();
  const approved = await approve(day);
  const dayPath = path + '/days/' + date;
  const entry = approved.medications[0]!;
  const { body: renamed } = await api.put(dayPath).send({
    ...write(approved.version), kind: 'medication', medicationId: entry.medicationId,
    value: { ...medicationInput, name: 'Renamed tablet', doseInstructions: 'New instructions' },
  }).expect(200);
  expect(renamed).toMatchObject({ scheduleStatus: 'approved', scheduleTimingChanged: false });
  const { body: sameWindow } = await api.put(dayPath).send({
    ...write(renamed.version), kind: 'window', value: day.medicationWindow,
  }).expect(200);
  expect(sameWindow).toMatchObject({ scheduleStatus: 'approved', scheduleTimingChanged: false });
  const { body: changed } = await api.put(dayPath).send({
    ...write(sameWindow.version), kind: 'window', value: { ...day.medicationWindow, end: '09:30' },
  }).expect(200);
  expect(changed).toMatchObject({ scheduleStatus: 'needs-review', scheduleTimingChanged: true });
  const pin = url(day) + '/doses/' + day.obligations[0]!.id + '/pin';
  const { body: pinned } = await api.put(pin).send({ ...write(changed.version), pinnedAt: '2099-01-02T08:00:00Z' }).expect(200);
  expect(pinned.scheduleTimingChanged).toBe(true);
  const { body: samePin } = await api.put(pin).send({ ...write(pinned.version), pinnedAt: '2099-01-02T08:00:00Z' }).expect(200);
  expect(samePin.scheduleTimingChanged).toBe(false);
});

it.each([undefined, 'any', 'prefer-start'] as const)('inherits live timing for legacy %s without replacing two patient windows', async (legacy) => {
  const catalogRules = { ...medicationInput, allowedWindows: [{ start: '08:00', end: '08:30' }] };
  const { day, path } = await setup([catalogRules], { start: '08:00', end: '18:00' });
  const { medicationId, id: dayMedicationId } = day.medications[0]!;
  const rules = {
    ...medicationInput, allowedWindows: [{ start: '09:00', end: '11:00' }, { start: '14:00', end: '16:00' }],
    minIntervalMinutes: 240, windowTimingPreference: legacy,
  };
  // Reproduce the JSON written by the previous editor, including both values it could copy.
  const db = app.get(DataSource);
  await db.query('UPDATE patient_regimen_revision SET rules = ? WHERE medication_id = ?', [JSON.stringify(rules), medicationId]);
  await db.query('UPDATE day_medication SET rules = ? WHERE id = ?', [JSON.stringify(rules), dayMedicationId]);
  await db.query("UPDATE dose_obligation SET medication = json_set(medication, '$.rules', json(?)) WHERE day_medication_id = ?",
    [JSON.stringify(rules), dayMedicationId]);
  const approved = await approve(day);
  expect(approved.obligations.map(({ currentPlannedAt }) => currentPlannedAt?.slice(11, 16))).toEqual(['09:00', '16:00']);
  const previous = await preview(approved);
  await api.put('/api/medications/' + medicationId).send({ ...catalogRules, windowTimingPreference: 'prefer-start' }).expect(200);
  await api.post(url(day) + '/schedule-apply').send({ ...write(approved.version), proposalId: previous.id })
    .expect(409).expect(({ body }) => expect(body.code).toBe('schedule-context-changed'));
  const next: DayPlan = (await api.post(path + '/days/2099-01-03').send(key()).expect(201)).body;
  for (const snapshot of [approved, next]) {
    expect((await preview(snapshot)).result).toMatchObject({
      status: 'optimal', assignments: [{ localTime: '09:00' }, { localTime: '14:00' }], unresolved: [],
    });
  }
  await api.get(url(day)).expect(200, approved);
});

it('keeps explicit timing choices across catalog edits and clears them through the dated refresh flow', async () => {
  const rules = { ...medicationInput, requiredCount: 1, allowedWindows: [{ start: '08:00', end: '10:00' }] };
  const { day, path } = await setup([rules]);
  const { medicationId } = day.medications[0]!;
  const catalog = '/api/medications/' + medicationId;
  const dayPath = path + '/days/' + date;
  const edit = { kind: 'medication', medicationId };
  const times = async (snapshot: DayPlan) => (await preview(snapshot)).result.assignments.map(({ localTime }) => localTime);
  const early: DayPlan = (await api.put(dayPath).send({
    ...write(day.version), ...edit, scope: 'future', expectedPatientVersion: day.patientVersion,
    windowTimingOverride: 'prefer-start',
  }).expect(200)).body;
  expect(await times(early)).toEqual(['08:00']);

  const nextDate = '2099-01-03';
  const nextPath = path + '/days/' + nextDate;
  const next: DayPlan = (await api.post(nextPath).send(key()).expect(201)).body;
  const proposal = await preview(next);
  await api.put(catalog).send({ ...rules, windowTimingPreference: 'prefer-start' }).expect(200);
  await api.post(url(next) + '/schedule-apply').send({ ...write(next.version), proposalId: proposal.id }).expect(200);
  const { scheduleTimingChanged, ...spread }: DayEditResult = (await api.put(dayPath).send({
    ...write(early.version), ...edit, windowTimingOverride: 'any',
  }).expect(200)).body;
  expect(scheduleTimingChanged).toBe(true);
  expect(await times(spread)).toEqual(['09:00']);
  await api.put(catalog).send(rules).expect(200);
  await api.put(catalog).send({ ...rules, windowTimingPreference: 'prefer-start' }).expect(200);
  expect(await times(spread)).toEqual(['09:00']);

  const regimenPath = path + '/regimen/' + nextDate;
  await api.put(regimenPath).send({
    ...write(spread.patientVersion), medicationId, windowTimingOverride: null,
  }).expect(200);
  await api.put(catalog).send(rules).expect(200);
  const pending: DayPlan = (await api.get(nextPath).expect(200)).body;
  expect(await times(pending)).toEqual(['08:00']);
  const refreshed: DayPlan = (await api.put(nextPath).send({
    ...write(pending.version), kind: 'refresh', baselineToken: pending.refreshReview!.token,
  }).expect(200)).body;
  expect(await times(refreshed)).toEqual(['09:00']);
  expect(refreshed.obligations[0]?.currentPlannedAt).toBe(nextDate + 'T08:00:00.000Z');
  expect(refreshed.medications[0]?.rules).toMatchObject(rules);
  await api.get(dayPath).expect(200, { ...spread, patientVersion: spread.patientVersion + 1 });
});

it('uses live timing when automatically replanning after a given dose', async () => {
  const rules = { ...medicationInput, allowedWindows: [{ start: '08:00', end: '12:00' }], minIntervalMinutes: 60 };
  const { day } = await setup([rules], { start: '08:00', end: '12:00' });
  const ready = await approve(day);
  const occurredAt = date + 'T08:30:00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
  const first = ready.obligations[0]!;
  const { body: saved } = await api.post('/api/doses/' + first.id + '/events')
    .send({ ...write(ready.version), status: 'given', occurredAt }).expect(201);
  await api.put('/api/medications/' + first.medication.medicationId)
    .send({ ...rules, windowTimingPreference: 'prefer-start' }).expect(200);
  const before: DayPlan = (await api.get(url(day)).expect(200)).body;
  const proposal = await preview(before, { ...write(saved.ownerDayVersion), administrationEventId: saved.event.id });
  expect(proposal.result).toMatchObject({ status: 'optimal', assignments: [{ localTime: '09:30' }] });
  const { body: approved } = await api.post(url(day) + '/schedule-apply')
    .send({ ...write(before.version), proposalId: proposal.id }).expect(200);
  expect(approved.obligations[0]).toEqual(saved.obligation);
  await api.post('/api/events/' + saved.event.id + '/corrections').send({
    ...write(approved.version), status: 'given', occurredAt: date + 'T08:30:00+00:00', reason: 'Corrected the note.',
  }).expect(201);
  await api.get(url(day)).expect(200).expect(({ body }) => {
    expect(body.scheduleStatus).toBe('approved');
    expect(body.obligations).toEqual(approved.obligations);
  });
});

it('previews a late wake, saves the proposal boundary once and leaves the next day at its usual hours', async () => {
  const { day, path } = await setup([medicationInput], { start: '08:00', end: '18:00' });
  const scheduleFrom = date + 'T09:00:00.000Z';
  const proposal = await preview(day, Object.assign(write(day.version), { scheduleFrom }));
  expect(proposal.result.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual([scheduleFrom, date + 'T18:00:00.000Z']);
  await api.get(url(day)).expect(200, day);
  const ready: DayPlan = (await api.post(url(day) + '/schedule-apply')
    .send({ ...write(day.version), proposalId: proposal.id }).expect(200)).body;
  expect(ready).toMatchObject({ scheduleFrom, medicationWindow: day.medicationWindow });
  const impossible = await preview(ready, Object.assign(write(ready.version), { scheduleFrom: date + 'T18:01:00Z' }));
  expect(impossible.result.status).toBe('infeasible');
  await api.post(url(day) + '/schedule-apply').send({ ...write(ready.version), proposalId: impossible.id }).expect(409);
  await api.get(url(day)).expect(200, ready);
  expect(await approve(ready)).toMatchObject({ scheduleFrom, obligations: ready.obligations });
  const next: DayPlan = (await api.post(path + '/days/2099-01-03').send(key()).expect(201)).body;
  expect(next).toMatchObject({ scheduleFrom: null, medicationWindow: day.medicationWindow });
  expect((await preview(next)).result.assignments[0]?.scheduledAt).toBe('2099-01-03T08:00:00.000Z');
});

it('keeps a late actual at its exact recorded time and spaces the next dose from it', async () => {
  const { day } = await setup([{ ...medicationInput, fixedTimes: ['08:00'], minIntervalMinutes: 120 }], { start: '08:00', end: '11:30' });
  const ready = await approve(day);
  const first = ready.obligations.find(({ currentPlannedAt }) => currentPlannedAt === date + 'T08:00:00.000Z')!;
  const eventPath = '/api/doses/' + first.id + '/events';
  const occurredAt = date + 'T09:17:00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
  await api.post(eventPath).send({ ...write(ready.version), status: 'given', occurredAt }).expect(201);
  const before: DayPlan = (await api.get(url(day)).expect(200)).body;
  const history = (await api.get(eventPath).expect(200)).body;
  const scheduleFrom = date + 'T08:00:00.000Z';
  const proposal = await preview(before, Object.assign(write(before.version), { scheduleFrom }));
  expect(proposal.result).toMatchObject({ status: 'optimal', assignments: [{ scheduledAt: date + 'T11:30:00.000Z' }] });
  const after: DayPlan = (await api.post(url(day) + '/schedule-apply')
    .send({ ...write(before.version), proposalId: proposal.id }).expect(200)).body;
  // The window opens at 8:00, so that start plans the whole day and none is saved.
  expect(after.scheduleFrom).toBeNull();
  expect(after.obligations.find(({ id }) => id === first.id)).toEqual(before.obligations.find(({ id }) => id === first.id));
  expect((await api.get(eventPath).expect(200)).body.events).toEqual(history.events);
});

it('rejects malformed, offsetless and off-date resume times', async () => {
  const { day } = await setup();
  for (const scheduleFrom of ['09:01', date + 'T09:01:00', date + 'T23:30:00-02:00']) {
    await api.post(url(day) + '/schedule-preview').send({ ...write(day.version), scheduleFrom }).expect(400);
  }
});

it.each([['11:30', '14:00'], ['12:00', '14:00'], ['12:30', null]])(
  'replans after an 11:00 dose is given at %s and retains the schedule if the remaining dose cannot fit', async (actual, next) => {
    const { day } = await setup([{ ...medicationInput, fixedTimes: ['11:00'], minIntervalMinutes: 120 }], { start: '08:00', end: '14:00' });
    const ready = await approve(day);
    const first = ready.obligations.find(({ currentPlannedAt }) => currentPlannedAt === date + 'T11:00:00.000Z')!;
    const occurredAt = date + 'T' + actual + ':00.000Z';
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
    const eventPath = '/api/doses/' + first.id + '/events';
    const { body: saved } = await api.post(eventPath).send({ ...write(ready.version), status: 'given', occurredAt }).expect(201);
    const before: DayPlan = (await api.get(url(day)).expect(200)).body;
    expect(before.version).toBe(saved.ownerDayVersion);
    const proposal = await preview(before, write(saved.ownerDayVersion));
    const apply = api.post(url(day) + '/schedule-apply').send({ ...write(saved.ownerDayVersion), proposalId: proposal.id });
    if (next === null) {
      expect(proposal.result).toMatchObject({ status: 'infeasible', assignments: [] });
      await apply.expect(409);
      await api.get(url(day)).expect(200, before);
    } else {
      expect(proposal.result).toMatchObject({ status: 'optimal', assignments: [{ scheduledAt: date + 'T' + next + ':00.000Z' }] });
      await apply.expect(200).expect(({ body }) => {
        expect(body).toMatchObject({ scheduleFrom: null, medicationWindow: day.medicationWindow });
        expect(body.obligations.find(({ id }: { id: string }) => id === first.id)).toEqual(saved.obligation);
      });
    }
    await api.get(eventPath).expect(200).expect(({ body }) => expect(body.events).toEqual([saved.event]));
  },
);

it('keeps automatic regeneration after the actual while allowing a manual full-day retry', async () => {
  const { day: draft } = await setup([
    { ...medicationInput, requiredCount: 4, dailyMaximum: 4, minIntervalMinutes: 240 },
    { ...medicationInput, name: 'Fictional B', requiredCount: 1 },
  ], { start: '06:00', end: '22:00' });
  const day = await approve(draft);
  const recorded = day.obligations.find(({ medication }) => medication.rules.name === 'Fictional B')!;
  const occurredAt = date + 'T11:30:00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
  const { body: saved } = await api.post('/api/doses/' + recorded.id + '/events')
    .send({ ...write(day.version), status: 'given', occurredAt }).expect(201);
  const before: DayPlan = (await api.get(url(day)).expect(200)).body;
  const automatic = await api.post(url(day) + '/schedule-preview')
    .send({ ...write(saved.ownerDayVersion), administrationEventId: saved.event.id }).expect(201);
  expect(automatic.body.result).toMatchObject({ status: 'optimal', assignments: [] });
  const manual = await preview(before);
  expect(manual.result).toMatchObject({ status: 'optimal', unresolved: [] });
  expect(Date.parse(manual.result.assignments[0]!.scheduledAt)).toBeLessThan(Date.parse(occurredAt));
  await api.post(url(day) + '/schedule-apply').send({ ...write(before.version), proposalId: manual.id }).expect(200)
    .expect(({ body }) => expect(body.scheduleFrom).toBeNull());
});

it('keeps the first schedule manual after a same-day Given outcome', async () => {
  const { day } = await setup();
  const occurredAt = date + 'T08:30:00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
  const { body: saved } = await api.post('/api/doses/' + day.obligations[0]!.id + '/events')
    .send({ ...write(day.version), status: 'given', occurredAt }).expect(201);
  await api.post(url(day) + '/schedule-preview')
    .send({ ...write(saved.ownerDayVersion), administrationEventId: saved.event.id }).expect(409);
  const { body: current } = await api.get(url(day)).expect(200);
  expect(current.scheduleStatus).toBe('draft');
  expect((await approve(current)).obligations[0]).toEqual(saved.obligation);
});

it('automatically replans only the administered medication component and keeps an incomplete unrelated plan unchanged', async () => {
  await api.put('/api/clinic-settings').send({ timezone: 'UTC', medicationWindow: { start: '08:00', end: '16:00' } }).expect(200);
  const patient = (await api.post('/api/patients').send({ password: 'test', ...key(), name: 'Fictional patient', medicationWindow: null }).expect(201)).body;
  const path = '/api/patients/' + patient.id;
  const medications: Medication[] = [];
  for (const name of ['Fictional A', 'Fictional B', 'Fictional C', 'Fictional D']) {
    medications.push((await api.post('/api/medications').send({ ...medicationInput, name, requiredCount: 1 }).expect(201)).body);
  }
  const [a, b, c] = medications as [Medication, Medication, Medication, Medication];
  await api.put('/api/medications/' + b.id).send({ ...medicationInput, name: b.name, requiredCount: 1,
    separations: [{ medicationId: a.id, minimumMinutes: 60 }],
  }).expect(200);
  await api.put('/api/medications/' + c.id).send({ ...medicationInput, name: c.name, requiredCount: 1,
    separations: [{ medicationId: b.id, minimumMinutes: 60 }],
  }).expect(200);
  for (const [index, medication] of medications.entries()) {
    await api.put(path + '/regimen/' + date).send({ ...write(index + 1), medicationId: medication.id }).expect(200);
  }
  const draft: DayPlan = (await api.post(path + '/days/' + date).send(key()).expect(201)).body;
  const approved = await approve(draft);
  const administered = approved.obligations.find(({ medication }) => medication.medicationId === a.id)!;
  const unrelated = approved.obligations.find(({ medication }) => medication.medicationId === medications[3]!.id)!;
  await app.get(DataSource).query("UPDATE dose_obligation SET status = 'delayed', current_planned_at = NULL WHERE id = ?", [unrelated.id]);

  const occurredAt = date + 'T09:17:00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
  const saved = (await api.post('/api/doses/' + administered.id + '/events')
    .send({ ...write(approved.version), status: 'given', occurredAt }).expect(201)).body;
  const previewInput = { ...write(saved.ownerDayVersion), administrationEventId: saved.event.id };
  const proposal: ScheduleProposal = (await api.post(url(approved) + '/schedule-preview').send(previewInput).expect(201)).body;
  expect(proposal.result.assignments.map(({ medicationId }) => medicationId).sort()).toEqual([b.id, c.id].sort());
  const retried = await api.post(url(approved) + '/schedule-preview').send(previewInput).expect(201);
  expect(retried.body).toEqual(proposal);

  const updated: DayPlan = (await api.post(url(approved) + '/schedule-apply')
    .send({ ...write(saved.ownerDayVersion), proposalId: proposal.id }).expect(200)).body;
  expect(updated.scheduleStatus).toBe('needs-review');
  expect(updated.obligations.find(({ id }) => id === unrelated.id)).toMatchObject({ status: 'delayed', currentPlannedAt: null });
  await api.post(url(approved) + '/schedule-preview')
    .send({ ...write(updated.version), administrationEventId: saved.event.id }).expect(409);
  await api.post(url(approved) + '/schedule-preview')
    .send({ ...write(updated.version), administrationEventId: randomUUID() }).expect(409);
  await api.post(url(approved) + '/schedule-preview')
    .send({ ...write(updated.version), administrationEventId: saved.event.id, scheduleFrom: occurredAt }).expect(400);
});

it('rejects a full-window proposal created before same-day actuals always bounded remaining slots', async () => {
  const { day } = await setup([{ ...medicationInput, minIntervalMinutes: 120 }], { start: '08:00', end: '14:00' });
  const ready = await approve(day);
  const occurredAt = date + 'T12:00:00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
  const eventPath = '/api/doses/' + ready.obligations[0]!.id + '/events';
  await api.post(eventPath).send({ ...write(ready.version), status: 'given', occurredAt }).expect(201);
  const before: DayPlan = (await api.get(url(day)).expect(200)).body;
  const proposal = await preview(before);
  expect(proposal.result.status).toBe('optimal');
  const database = app.get(DataSource);
  const owner = await findDay(database.manager, { id: day.id });
  const { scheduleFrom, ...previousSource } = await readScheduleDay(database.manager, owner);
  expect(scheduleFrom).toBeNull();
  const actuals = await app.get(ScheduleActuals).read(database.manager, owner.patientId, owner.id);
  const oldFingerprint = createHash('sha256').update(JSON.stringify([previousSource, actuals])).digest('hex');
  await database.query('UPDATE schedule_proposal SET context_fingerprint = ? WHERE id = ?', [oldFingerprint, proposal.id]);

  await api.post(url(day) + '/schedule-apply').send({ ...write(before.version), proposalId: proposal.id })
    .expect(409).expect(({ body }) => expect(body.code).toBe('schedule-context-changed'));
  await api.get(url(day)).expect(200, before);
});

it('generates no required doses at zero and reconciles positive and zero day overrides', async () => {
  const { day, path } = await setup([{ ...medicationInput, requiredCount: 0 }]);
  const medicationId = day.medications[0]!.medicationId;
  const dayPath = path + '/days/' + date;
  expect(day.medications[0]!.rules.requiredCount).toBe(0);
  expect(day.obligations).toEqual([]);
  expect((await preview(day)).result).toMatchObject({ status: 'optimal', assignments: [], unresolved: [] });

  const increased: DayPlan = (await api.put(dayPath).send({ ...write(day.version), kind: 'medication', medicationId,
    value: medicationInput }).expect(200)).body;
  expect(increased.obligations.map(({ status }) => status)).toEqual(['pending', 'pending']);
  const approved = await approve(increased);
  const first = approved.obligations[0]!;
  const pinned: DayPlan = (await api.put(url(day) + '/doses/' + first.id + '/pin')
    .send({ ...write(approved.version), pinnedAt: first.currentPlannedAt }).expect(200)).body;
  const zero = { ...write(pinned.version), kind: 'medication', medicationId, value: { ...medicationInput, requiredCount: 0 } };
  await api.put(dayPath).send(zero).expect(409).expect(({ body }) => expect(body.code).toBe('pinned-cancellation'));
  const reduced: DayPlan = (await api.put(dayPath).send({ ...zero, confirmPinnedCancellation: true }).expect(200)).body;
  expect(reduced.obligations).toMatchObject(approved.obligations.map(({ id, currentPlannedAt, originalScheduledAt }) => ({
    id, currentPlannedAt, originalScheduledAt, status: 'cancelled',
  })));
  expect((await preview(reduced)).result).toMatchObject({ status: 'optimal', assignments: [] });
});

it('preserves catalog rules and day history across the zero-count migration', async () => {
  const { day, path } = await setup([{ ...medicationInput, fixedTimes: ['08:00'], allowedWindows: [{ start: '08:00', end: '10:00' }] },
    { ...medicationInput, name: 'Fictional B' }]);
  const first = day.medications.find(({ rules }) => rules.name === medicationInput.name)!;
  const second = day.medications.find(({ medicationId }) => medicationId !== first.medicationId)!;
  const firstPath = '/api/medications/' + first.medicationId;
  const saved = (await api.put(firstPath).send({ ...first.rules,
    separations: [{ medicationId: second.medicationId, minimumMinutes: 30 }],
  }).expect(200)).body;
  const approved = await approve(day);
  const dose = approved.obligations[0]!;
  const eventPath = '/api/doses/' + dose.id + '/events';
  await api.post(eventPath).send({ ...write(approved.version), status: 'missed' }).expect(201);
  const history = (await api.get(eventPath).expect(200)).body;
  const plannedDay = (await api.get(url(day)).expect(200)).body;
  const database = app.get(DataSource);

  // The legacy fixture predates schedule activity.
  await database.query('DELETE FROM patient_schedule_activity');
  await omitSnapshotsFromLegacyFixture(database);
  await rollBackTo(database, OptionalAdministrationDetails1795564800004.name);
  expect(await database.query('SELECT name FROM medication WHERE id = ?', [first.medicationId])).toEqual([{ name: saved.name }]);
  await database.runMigrations();
  await api.get(firstPath).expect(401);
  // The rollback removed staff, and this in-memory app cannot restart to reseed them.
  await database.transaction(seedDevelopmentStaff);
  api = await staffSession(app);
  await api.get(firstPath).expect(200, saved);
  await api.get(url(day)).expect(200, plannedDay);
  await api.get(eventPath).expect(200, history);
  await api.put(path + '/days/' + date).send({ ...write(plannedDay.version), kind: 'medication',
    medicationId: dose.medication.medicationId, value: { ...dose.medication.rules, requiredCount: 0, fixedTimes: [] },
  }).expect(409);
  await api.get(eventPath).expect(200, history);
  expect(await database.query('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
  expect(await database.query('PRAGMA foreign_key_check')).toEqual([]);
  await expect(database.query('DELETE FROM medication WHERE id = ?', [first.medicationId])).rejects.toThrow(/FOREIGN KEY/);

  const zero = (await api.post('/api/medications').send({ ...medicationInput, requiredCount: 0 }).expect(201)).body;
  await rollBackTo(database, ZeroRequiredMedicationCount1795564800005.name);
  await expect(database.undoLastMigration()).rejects.toThrow('CHECK constraint failed');
  await database.runMigrations();
  await database.transaction(seedDevelopmentStaff);
  api = await staffSession(app);
  await api.get('/api/medications/' + zero.id).expect(200, zero);
  await api.get(eventPath).expect(200, history);
  expect(await database.query('PRAGMA foreign_key_check')).toEqual([]);
});

it('plans four doses for the entire first day with no anchor and enforces same-day spacing', async () => {
  const { day, path } = await setup([{ ...medicationInput, requiredCount: 4, dailyMaximum: 4,
    minIntervalMinutes: 60, maxIntervalMinutes: 60 }], { start: '08:00', end: '11:30' });
  const meeting = (await api.post('/api/meetings').send({
    name: 'Fictional check-in', startTime: '08:00', durationMinutes: 15,
  }).expect(201)).body;
  const edited: DayPlan = (await api.put(path + '/days/' + date).send({ ...write(day.version), kind: 'meeting', meetingId: meeting.id }).expect(200)).body;
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-01-04T00:00:00Z'));
  const approved = await approve(edited);
  expect(approved.obligations.map(({ currentPlannedAt }) => currentPlannedAt).sort()).toEqual(
    ['08:30', '09:30', '10:30', '11:30'].map((time) => date + 'T' + time + ':00.000Z'),
  );
  expect(approved.scheduleCarryForward).toEqual([]);
});

it('keeps an approved midnight slot independent of a meeting assigned to the previous day', async () => {
  const { day, path } = await setup([{ ...medicationInput, requiredCount: 1 }], { start: '00:00', end: '00:00' });
  const priorPath = path + '/days/2099-01-01';
  const prior: DayPlan = (await api.post(priorPath).send(key()).expect(201)).body;
  const approved = await approve(day);
  const meeting = (await api.post('/api/meetings').send({
    name: 'Fictional late meeting', startTime: '23:45', durationMinutes: 60,
  }).expect(201)).body;
  await api.put(priorPath).send({ ...write(prior.version), kind: 'meeting', meetingId: meeting.id }).expect(200);

  await api.get(url(day)).expect(200, approved);
  expect((await preview(approved)).result).toMatchObject({ status: 'optimal', assignments: [{ scheduledAt: date + 'T00:00:00.000Z' }] });
});

it('persists preview receipts, applies exactly once and preserves original times across regeneration', async () => {
  const { day, path } = await setup();
  const previewInput = write(day.version);
  const first = await preview(day, previewInput);
  expect(first.result).toMatchObject({ status: 'optimal', assignments: [{ previousAt: null }, { previousAt: null }] });
  expect(await preview(day, previewInput)).toEqual(first);
  const applyInput = { ...write(day.version), proposalId: first.id };
  const approved: DayPlan = (await api.post(url(day) + '/schedule-apply').send(applyInput).expect(200)).body;
  await api.post(url(day) + '/schedule-apply').send(applyInput).expect(200, approved);
  await api.post(url(day) + '/schedule-apply').send({ ...write(day.version), proposalId: first.id }).expect(409);
  expect(approved.version).toBe(day.version + 1);
  expect(approved.obligations.map(({ originalScheduledAt }) => originalScheduledAt).sort()).toEqual([
    date + 'T08:00:00.000Z', date + 'T10:00:00.000Z',
  ]);
  const moved: DayPlan = (await api.put(path + '/days/' + date).send({
    ...write(approved.version), kind: 'window', value: { start: '08:30', end: '09:30' },
  }).expect(200)).body;
  const second = await preview(moved);
  const regenerated: DayPlan = (await api.post(url(day) + '/schedule-apply').send({ ...write(moved.version), proposalId: second.id }).expect(200)).body;
  expect(regenerated.obligations.map(({ originalScheduledAt }) => originalScheduledAt)).toEqual(
    approved.obligations.map(({ originalScheduledAt }) => originalScheduledAt),
  );
  expect(regenerated.obligations.map(({ currentPlannedAt }) => currentPlannedAt).sort()).toEqual([
    date + 'T08:30:00.000Z', date + 'T09:30:00.000Z',
  ]);
});

it('allows an unchanged day proposal after a neighboring change and rejects stale revisions', async () => {
  const { day, path } = await setup();
  const next = path + '/days/2099-01-03';
  const neighbor: DayPlan = (await api.post(next).send(key()).expect(201)).body;
  const proposal = await preview(day);
  const updating = api.put(next).send({
    ...write(neighbor.version), kind: 'window', value: { start: '08:30', end: '09:30' },
  });
  const editing = updating.expect(200).then(() => undefined);
  await editing;
  await api.post(url(day) + '/schedule-apply').send({ ...write(day.version), proposalId: proposal.id })
    .expect(200);
  await api.post(url(day) + '/schedule-preview').send(write(day.version)).expect(409);
});

it('does not persist a preview when the selected day changes while the worker runs', async () => {
  const { day } = await setup();
  const emit = Worker.prototype.emit;
  let dayChange: Promise<DayPlan> | undefined;
  vi.spyOn(Worker.prototype, 'emit').mockImplementation(function (this: Worker, event, ...args) {
    if (event === 'message' && args[0]?.type === 'started' && !dayChange) {
      dayChange = app.get(DaysService).update(day.patientId, date, {
        ...write(day.version), kind: 'window', value: { start: '08:30', end: '09:30' },
      });
    }
    return Reflect.apply(emit, this, [event, ...args]);
  });

  await api.post(url(day) + '/schedule-preview').send(write(day.version))
    .expect(409).expect(({ body }) => expect(body.currentVersion).toBe(day.version + 1));
  expect(await dayChange).toMatchObject({ version: day.version + 1 });
  expect(await app.get(DataSource).query('SELECT count(*) AS total FROM schedule_proposal')).toEqual([{ total: 0 }]);
});

it('checks the selected day effective event identity across concurrent writes', async () => {
  const { day, path } = await setup([medicationInput], undefined, '2099-01-01');
  const neighbor: DayPlan = (await api.post(path + '/days/2099-01-01').send(key()).expect(201)).body;
  const obligationId = day.obligations[0]!.id;
  const database = app.get(DataSource);
  await database.query("UPDATE dose_obligation SET status = 'given' WHERE id = ?", [obligationId]);
  const actuals = vi.spyOn(app.get(ScheduleActuals), 'read').mockResolvedValue([
    { obligationId, occurredAt: date + 'T08:13:00Z', eventId: 'before-correction' },
  ]);
  const proposal = await preview(day, { ...write(day.version), scheduleFrom: date + 'T08:17:00Z' });
  expect(proposal.result.status).toBe('optimal');

  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const subscriber = {
    async beforeTransactionCommit() {
      if (!database.subscribers.includes(subscriber)) return;
      database.subscribers.splice(database.subscribers.indexOf(subscriber), 1);
      started.resolve();
      await release.promise;
      actuals.mockResolvedValue([{ obligationId, occurredAt: date + 'T08:13:00Z', eventId: 'after-correction' }]);
    },
  };
  database.subscribers.push(subscriber);
  const correcting = api.put(path + '/days/2099-01-01').send({
    ...write(neighbor.version), kind: 'window', value: { start: '08:30', end: '10:00' },
  }).then((response) => expect(response.status).toBe(200));
  await started.promise;
  // Exercise the scheduler queue directly while authentication also waits on the open transaction.
  const applying = expect(app.get(SchedulingService).apply(day.id, { ...write(day.version), proposalId: proposal.id }))
    .rejects.toMatchObject({ response: { code: 'schedule-context-changed' } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  release.resolve();
  await Promise.all([correcting, applying]);

  const current = await preview(day);
  actuals.mockResolvedValue([{ obligationId, occurredAt: date + 'T08:13:00Z', eventId: 'identity-only-change' }]);
  await api.post(url(day) + '/schedule-apply').send({ ...write(day.version), proposalId: current.id })
    .expect(409).expect(({ body }) => expect(body.code).toBe('schedule-context-changed'));
});

it('keeps delayed obligations on their owner day and ignores its stored overnight bounds', async () => {
  const { day, path } = await setup([{ ...medicationInput, requiredCount: 1, minIntervalMinutes: 60, maxIntervalMinutes: 60 }],
    undefined, '2099-01-01');
  const yesterday: DayPlan = (await api.post(path + '/days/2099-01-01').send(key()).expect(201)).body;
  const pastPlan = '2099-01-01T09:00:00.000Z';
  const database = app.get(DataSource);
  await database.query("UPDATE dose_obligation SET status = 'delayed', current_planned_at = ?, original_scheduled_at = ? WHERE id = ?",
    [pastPlan, pastPlan, yesterday.obligations[0]!.id]);
  const bounds = [{ medicationId: yesterday.medications[0]!.medicationId, sourceObligationId: yesterday.obligations[0]!.id,
    anchorAt: pastPlan, earliestAt: date + 'T12:00:00.000Z', deadlineAt: date + 'T12:00:00.000Z' }];
  await database.query('UPDATE day_plan SET schedule_carry_forward = ? WHERE id = ?', [JSON.stringify(bounds), yesterday.id]);
  const old = await preview(yesterday);
  const receiving = await approve(day);
  expect(receiving.scheduledCarryovers).toEqual([]);
  expect(receiving.scheduleCarryForward).toEqual([]);
  expect(receiving.obligations).toMatchObject([{ id: day.obligations[0]!.id, currentPlannedAt: date + 'T09:00:00.000Z' }]);
  const owner = (await api.get(url(yesterday)).expect(200)).body;
  expect(owner).toMatchObject({ version: yesterday.version, scheduleCarryForward: [], obligations: [{
    id: yesterday.obligations[0]!.id, status: 'delayed', originalScheduledAt: pastPlan, currentPlannedAt: pastPlan,
  }] });
  await api.post(url(yesterday) + '/schedule-apply').send({ ...write(yesterday.version), proposalId: old.id }).expect(200);
  expect(await database.query('SELECT schedule_carry_forward AS bounds FROM day_plan WHERE id = ?', [yesterday.id]))
    .toEqual([{ bounds: JSON.stringify(bounds) }]);
});

it('rejects non-approvable and malformed proposals and resolves legacy given doses without an actual anchor', async () => {
  const { day } = await setup([{ ...medicationInput, fixedTimes: ['08:00'] }], { start: '08:30', end: '10:00' });
  const invalid = await preview(day);
  expect(invalid.result.status).toBe('infeasible');
  await api.post(url(day) + '/schedule-apply').send({ ...write(day.version), proposalId: invalid.id }).expect(409);
  await api.post(url(day) + '/schedule-preview').send({ ...write(day.version), now: date }).expect(400);

  const other = (await setup()).day;
  await app.get(DataSource).query("UPDATE dose_obligation SET status = 'given' WHERE id = ?", [other.obligations[0]!.id]);
  const proposal = await preview(other);
  expect(proposal.result).toMatchObject({ status: 'optimal', assignments: [{ obligationId: other.obligations[1]!.id }] });
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(date + 'T09:01:00Z'));
  await api.post(url(other) + '/schedule-apply').send({ ...write(other.version), proposalId: proposal.id }).expect(200);
});

it('pins and unpins outstanding doses with revision validation and invalidates proposals', async () => {
  const { day } = await setup();
  const original = await preview(day);
  const pin = url(day) + '/doses/' + day.obligations[0]!.id + '/pin';
  await api.put(pin).send({ ...write(day.version), pinnedAt: date + 'T09:01:00Z' }).expect(400);
  const pinned: DayPlan = (await api.put(pin).send({ ...write(day.version), pinnedAt: date + 'T09:00:00Z' }).expect(200)).body;
  expect(pinned.obligations[0]!.pinnedAt).toBe(date + 'T09:00:00.000Z');
  expect((await preview(pinned)).result.assignments).toContainEqual(expect.objectContaining({
    obligationId: day.obligations[0]!.id, scheduledAt: date + 'T09:00:00.000Z',
  }));
  await api.post(url(day) + '/schedule-apply').send({ ...write(pinned.version), proposalId: original.id }).expect(409);
  const unpinned = (await api.put(pin).send({ ...write(pinned.version), pinnedAt: null }).expect(200)).body;
  expect(unpinned.obligations[0].pinnedAt).toBeNull();
});

it('names the event blocking a pin and accepts its end time without changing the day on rejection', async () => {
  const { day } = await withWhatIfMeeting();
  const pin = url(day) + '/doses/' + day.obligations[0]!.id + '/pin';
  const response = await api.put(pin).send({ ...write(day.version), pinnedAt: date + 'T09:00:00Z' }).expect(400);
  expect(response.body.errors).toContainEqual({ field: 'pinnedAt', message: 'This time overlaps Demo group. Choose a time outside the event.' });
  await api.get(url(day)).expect(200, day);
  const accepted = await api.put(pin).send({ ...write(day.version), pinnedAt: date + 'T09:30:00Z' }).expect(200);
  expect(accepted.body.obligations[0].pinnedAt).toBe(date + 'T09:30:00.000Z');
});

it('rejects a pin before the saved resume time without invalidating the approved schedule', async () => {
  const { day } = await setup();
  const scheduleFrom = date + 'T09:00:00.000Z';
  const proposal = await preview(day, { ...write(day.version), scheduleFrom });
  const approved: DayPlan = (await api.post(url(day) + '/schedule-apply')
    .send({ ...write(day.version), proposalId: proposal.id }).expect(200)).body;
  const pin = url(day) + '/doses/' + day.obligations[0]!.id + '/pin';

  await api.put(pin).send({ ...write(approved.version), pinnedAt: date + 'T08:30:00Z' }).expect(400);
  await api.get(url(day)).expect(200, approved);
  await api.put(pin).send({ ...write(approved.version), pinnedAt: scheduleFrom }).expect(200);
});

it('benchmarks 20 medications, 60 administrations and 48 slots while serving HTTP health', async () => {
  const { day } = await setup(Array.from({ length: 20 }, (_, index) => ({
    ...medicationInput, name: 'Fictional ' + index, requiredCount: 3, minIntervalMinutes: 90,
  })), { start: '00:00', end: '23:30' }, date, date + 'T00:00:00Z');
  const workerStarted = Promise.withResolvers<void>();
  const emit = Worker.prototype.emit;
  vi.spyOn(Worker.prototype, 'emit').mockImplementation(function (this: Worker, event, ...args) {
    if (event === 'message' && args[0]?.type === 'started') workerStarted.resolve();
    return Reflect.apply(emit, this, [event, ...args]);
  });
  const start = performance.now();
  const proposalPromise = preview(day);
  await Promise.race([workerStarted.promise, proposalPromise]);
  const healthStart = performance.now();
  await request(app.getHttpServer()).get('/api/health').expect(200, { status: 'ok' });
  const healthMs = performance.now() - healthStart;
  const proposal = await proposalPromise;
  const roundTripMs = performance.now() - start;
  process.stdout.write('schedule benchmark ' + JSON.stringify({
    healthMs, roundTripMs, solverMs: proposal.solverMs, status: proposal.result.status, assignments: proposal.result.assignments.length,
  }) + '\n');
  expect(healthMs).toBeLessThan(1000);
  expect(proposal.solverMs).toBeLessThanOrEqual(2000);
  expect(['optimal', 'feasible']).toContain(proposal.result.status);
  const assignments = proposal.result.assignments;
  expect(new Set(assignments.map(({ obligationId }) => obligationId)).size).toBe(60);
  for (const group of Map.groupBy(assignments, ({ medicationId }) => medicationId).values()) {
    const times = group.map(({ scheduledAt }) => Date.parse(scheduledAt)).sort((a, b) => a - b);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(90 * 60_000);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(90 * 60_000);
  }
}, 15000);

it('gives staff the first cause from the last failed attempt on the current version, leaving trials out', async () => {
  // Three doses 4 h apart can't fit two hours.
  const { day, path } = await setup([{ ...medicationInput, requiredCount: 3, minIntervalMinutes: 240 }]);
  const summaries = '/api/patient-day-summaries?date=' + date;
  const cause = async () => (await api.get(summaries).expect(200)).body[0].day.scheduleCause as string | undefined;
  const expected = expect.stringContaining('Fictional A needs 4 h between doses.');
  expect(await cause()).toBeUndefined();

  const trial = await preview(day, { ...write(day.version), scheduleFrom: date + 'T09:00:00Z', overrides: {} });
  expect(trial).toMatchObject({ result: { status: 'infeasible' } });
  expect(await cause()).toBeUndefined();

  await preview(day, { ...write(day.version), scheduleFrom: date + 'T09:00:00Z' });
  expect(await cause()).toEqual(expected);

  const { body: patient } = await api.get(path).expect(200);
  const patientSession = request.agent(app.getHttpServer());
  await patientSession.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  await patientSession.get(summaries).expect(403);
  await request(app.getHttpServer()).get(summaries).expect(401);

  await api.put(path + '/days/' + date).send({ ...write(day.version), kind: 'window', value: { start: '08:00', end: '11:00' } }).expect(200);
  expect(await cause()).toBeUndefined();
});

it('leaves an unreadable proposal out of the causes instead of failing every summary', async () => {
  const { day } = await setup();
  await app.get(DataSource).query(`
    INSERT INTO schedule_proposal (id, day_id, created_at, context_fingerprint, solver_ms, result)
    VALUES ('broken', ?, '2099-01-02T00:00:00Z', 'x', 0, 'not json')
  `, [day.id]);
  const { body } = await api.get('/api/patient-day-summaries?date=' + date).expect(200);
  expect(body).toMatchObject([{ day: { scheduleStatus: 'draft' } }]);
  expect(body[0].day.scheduleCause).toBeUndefined();
});

it.each([
  ['Plan again', {}],
  ['Try a change', { overrides: {} }],
])('plans the whole day around an unrelated recorded dose when %s starts as the window opens', async (_dialog, trial) => {
  const spaced = { ...medicationInput, minIntervalMinutes: 240 };
  const other = { ...medicationInput, name: 'Fictional B', requiredCount: 1 };
  const { day } = await setup([spaced, other], { start: '08:00', end: '14:00' });
  const ready = await approve(day);
  const recorded = ready.obligations.find(({ medication }) => medication.rules.name === 'Fictional B')!;
  const occurredAt = date + 'T11:30:00.000Z';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(occurredAt));
  await api.post('/api/doses/' + recorded.id + '/events').send({ ...write(ready.version), status: 'given', occurredAt }).expect(201);
  const before: DayPlan = (await api.get(url(day)).expect(200)).body;

  const proposal = await preview(before, { ...write(before.version), ...trial, scheduleFrom: date + 'T08:00:00Z' });
  expect(proposal.result.status).toBe('optimal');
  const after: DayPlan = (await api.post(url(day) + '/schedule-apply')
    .send({ ...write(before.version), proposalId: proposal.id }).expect(200)).body;
  expect(after.scheduleFrom).toBeNull();
  expect(after.obligations.filter(({ medication }) => medication.rules.name === 'Fictional A')
    .map(({ currentPlannedAt }) => currentPlannedAt).sort()[0]).toBe(date + 'T08:00:00.000Z');
  expect(after.obligations.find(({ id }) => id === recorded.id)).toEqual(before.obligations.find(({ id }) => id === recorded.id));
});

it('drops a saved start when the whole day is planned again, and keeps a later one', async () => {
  const { day } = await setup([medicationInput], { start: '08:00', end: '18:00' });
  const replan = async (from: DayPlan, scheduleFrom: string): Promise<DayPlan> => {
    const proposal = await preview(from, { ...write(from.version), scheduleFrom });
    return (await api.post(url(day) + '/schedule-apply').send({ ...write(from.version), proposalId: proposal.id }).expect(200)).body;
  };
  const late = await replan(day, date + 'T12:00:00.000Z');
  expect(late.scheduleFrom).toBe(date + 'T12:00:00.000Z');
  const whole = await replan(late, date + 'T08:00:00.000Z');
  expect(whole.scheduleFrom).toBeNull();
  expect(whole.obligations.map(({ currentPlannedAt }) => currentPlannedAt).sort()[0]).toBe(date + 'T08:00:00.000Z');
  expect((await replan(whole, date + 'T08:01:00.000Z')).scheduleFrom).toBe(date + 'T08:01:00.000Z');
});

it.each([
  ['skipped by the spring change', '2026-03-08', '02:00', '2026-03-08T03:00:00-07:00'],
  ['repeated by the fall change', '2026-11-01', '01:00', '2026-11-01T01:00:00-07:00'],
  ['at midnight', '2026-11-24', '00:00', '2026-11-24T00:00:00-08:00'],
])('finds when a window opens at a time %s', (_case, day, start, opens) => {
  expect(windowOpening({ date: day, timezone: 'America/Los_Angeles', medicationWindow: { start, end: '12:00' } }))
    .toBe(Date.parse(opens));
});
