import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DayPlan, MedicationInput, ScheduleProposal } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdministrationLedger1795564800003 } from '../src/database/migrations/AdministrationLedger';
import { CorrectionMedicationSnapshot1795564800013 } from '../src/database/migrations/CorrectionMedicationSnapshot';
import { MealReplacementRequests1795564800012 } from '../src/database/migrations/MealReplacementRequests';
import { OptionalAdministrationDetails1795564800004 } from '../src/database/migrations/OptionalAdministrationDetails';
import { ScheduleProposals1795564800002 } from '../src/database/migrations/ScheduleProposals';
import { ZeroRequiredMedicationCount1795564800005 } from '../src/database/migrations/ZeroRequiredMedicationCount';
import { createApp } from '../src/main';
import { omitSnapshotsFromLegacyFixture, rollBackTo } from './roll-back-to';
import { staffSession } from './staff-session';

// Give file-backed ledger workflows room for SQLite writes, HTTP requests and worker startup on hosted Windows.
vi.setConfig({ testTimeout: 15_000 });

const date = '2099-01-02';
const next = '2099-01-03';
const medicationInput: MedicationInput = {
  name: 'Fictional A', strengthForm: 'Example form', doseInstructions: 'Example directions',
  requiredCount: 2, dailyMaximum: 2, allowedWindows: [], fixedTimes: [],
  minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
};
const key = () => ({ idempotencyKey: randomUUID() });
const write = (day: DayPlan) => ({ ...key(), expectedVersion: day.version });
const events = (id: string) => '/api/doses/' + id + '/events';
const corrections = (id: string) => '/api/events/' + id + '/corrections';
const schedule = (day: DayPlan) => '/api/days/' + day.id;
let app: Awaited<ReturnType<typeof createApp>>;
let api: Awaited<ReturnType<typeof staffSession>>;
let directory: string;
let database: string;

async function open() {
  app = await createApp(database);
  await app.init();
  api = await staffSession(app);
}

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(date + 'T07:00:00Z'));
  directory = await mkdtemp(join(tmpdir(), 'medspread-ledger-'));
  database = join(directory, 'test.sqlite');
  await open();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await app.close();
  await rm(directory, { recursive: true, force: true });
});

async function setup(rules = medicationInput, window = { start: '08:00', end: '10:00' }, timezone = 'UTC', regimenStartAt = date + 'T08:00:00Z') {
  await api.put('/api/clinic-settings').send({ timezone, medicationWindow: window }).expect(200);
  const patient = (await api.post('/api/patients').send({ password: 'test', ...key(), name: 'Fictional patient', medicationWindow: null }).expect(201)).body;
  const path = '/api/patients/' + patient.id;
  const medication = (await api.post('/api/medications').send(rules).expect(201)).body;
  await api.put(path + '/regimen/' + date).send({
    ...key(), expectedVersion: 1, medicationId: medication.id, regimenStartAt,
  }).expect(200);
  return { path, medication, day: await createDay(path, date) };
}

async function createDay(path: string, localDate: string): Promise<DayPlan> {
  return (await api.post(path + '/days/' + localDate).send(key()).expect(201)).body;
}

async function current(day: DayPlan): Promise<DayPlan> {
  return (await api.get(schedule(day)).expect(200)).body;
}

async function preview(day: DayPlan): Promise<ScheduleProposal> {
  return (await api.post(schedule(day) + '/schedule-preview').send(write(day)).expect(201)).body;
}

async function apply(day: DayPlan): Promise<DayPlan> {
  const proposal = await preview(day);
  return (await api.post(schedule(day) + '/schedule-apply').send({ ...write(day), proposalId: proposal.id }).expect(200)).body;
}

const staff = { staffDisplayName: '  Fictional recorder  ' };
const reason = { reason: 'Fictional explanation' };
const given = (day: DayPlan, occurredAt: string) => {
  vi.setSystemTime(new Date(Math.max(Date.now(), Date.parse(occurredAt))));
  return { ...write(day), ...staff, status: 'given', occurredAt };
};
const outcome = (day: DayPlan, status: string) => ({ ...write(day), ...staff, ...reason, status });
const context = (...days: DayPlan[]) => ({ expectedReceivingDays: days.map(({ date, version }) => ({ date, version })) });

it('includes the effective given time separately from the planned time in the staff patient day', async () => {
  const { path, day: draft } = await setup({ ...medicationInput, fixedTimes: ['08:00', '09:00'] });
  const day = await apply(draft);
  const dose = day.obligations.find(({ currentPlannedAt }) => currentPlannedAt === date + 'T08:00:00.000Z')!;
  const recorded = (await api.post(events(dose.id)).send(given(day, date + 'T08:15:00Z')).expect(201)).body;
  await api.post(corrections(recorded.event.id))
    .send(given(await current(day), date + 'T08:20:00Z')).expect(201);

  const { body } = await api.get(path + '/days/' + date).expect(200);
  expect(body.obligations).toContainEqual(expect.objectContaining({
    id: dose.id, status: 'given', currentPlannedAt: date + 'T08:00:00.000Z',
  }));
  expect(body.givenAtByObligation).toEqual({ [dose.id]: date + 'T08:20:00.000Z' });
  expect(body.receivedAdministrations).toEqual([]);
});

it('records and corrects outcomes without staff names or reasons, even when a discrepancy is stored', async () => {
  const { day: draft } = await setup(medicationInput, undefined, 'UTC', date + 'T12:00:00Z');
  const day = await apply(draft);
  const path = events(day.obligations[0]!.id);
  const recorded = (await api.post(path).send({ ...write(day), status: 'given', occurredAt: date + 'T06:45:00Z' }).expect(201)).body;
  expect(recorded.event).toMatchObject({ status: 'given', staffDisplayName: '', reason: null,
    discrepancies: expect.arrayContaining([expect.objectContaining({ ruleId: 'clinic-window' })]),
  });
  const firstId = day.obligations[0]!.id;
  const afterRecord = await current(day);
  expect(afterRecord.givenAtByObligation).toEqual({ [firstId]: date + 'T06:45:00.000Z' });
  expect(afterRecord.obligations[0]?.currentPlannedAt).toBe(day.obligations[0]?.currentPlannedAt);
  const correctedAt = date + 'T06:46:12.123Z';
  const correctedTime = (await api.post(corrections(recorded.event.id))
    .send({ ...write(afterRecord), status: 'given', occurredAt: correctedAt }).expect(201)).body;
  const afterCorrection = await current(day);
  expect(afterCorrection.givenAtByObligation).toEqual({ [firstId]: correctedAt });
  const corrected = (await api.post(corrections(correctedTime.event.id)).send({ ...write(afterCorrection), status: 'missed' }).expect(201)).body;
  expect(corrected.event).toMatchObject({ status: 'missed', staffDisplayName: '', reason: null, supersedesEventId: correctedTime.event.id });
  expect((await current(day)).givenAtByObligation).toBeUndefined();
  await api.get(path).expect(200).expect(({ body }) => expect(body.events).toEqual([recorded.event, correctedTime.event, corrected.event]));
  const second = day.obligations[1]!;
  vi.setSystemTime(new Date(second.currentPlannedAt!));
  await api.post(events(second.id)).send({ ...write(await current(day)), status: 'given', occurredAt: second.currentPlannedAt })
    .expect(201).expect(({ body }) => expect(body.event.discrepancies).toEqual([]));
});

it('rejects future actual times on both records and corrections without changing history', async () => {
  await api.get('/api/runtime-config').expect(200, { allowFutureAdministrations: false, debugTools: false, hostedDebug: false });
  const { day } = await setup();
  const path = events(day.obligations[0]!.id);
  const valid = given(day, date + 'T08:00:00Z');
  const future = { ...valid, occurredAt: date + 'T08:00:00.001Z', ...reason };
  await api.post(path).send(future).expect(400);
  await api.get(path).expect(200).expect(({ body }) => expect(body.events).toEqual([]));
  const recorded = (await api.post(path).send(valid).expect(201)).body;
  await api.post(corrections(recorded.event.id)).send({ ...future, ...write(await current(day)) }).expect(400);
  await api.get(path).expect(200).expect(({ body }) => expect(body.events).toEqual([recorded.event]));
});

it('allows future records and corrections in testing mode and timestamps both at the server clock', async () => {
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', '1');
  await app.close();
  await open();

  const { day } = await setup();
  const path = events(day.obligations[0]!.id);
  const occurredAt = date + 'T08:00:00.000Z';
  const input = { ...write(day), status: 'given', occurredAt };
  await api.post(path).send({ ...input, occurredAt: 'invalid' }).expect(400);
  const recorded = (await api.post(path).send(input).expect(201)).body;
  expect(recorded.event).toMatchObject({ occurredAt, recordedAt: date + 'T07:00:00.000Z' });

  vi.setSystemTime(new Date(date + 'T07:05:00Z'));
  const correctedTime = date + 'T08:30:00.000Z';
  const corrected = (await api.post(corrections(recorded.event.id)).send({
    ...input, ...write(await current(day)), occurredAt: correctedTime,
  }).expect(201)).body;
  expect(corrected.event).toMatchObject({
    occurredAt: correctedTime, recordedAt: date + 'T07:05:00.000Z', supersedesEventId: recorded.event.id,
  });
  await api.get('/api/runtime-config').expect(200, { allowFutureAdministrations: true, debugTools: true, hostedDebug: false });
});

it('rejects testing mode at production startup', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', '1');
  await expect(createApp(':memory:').then((productionApp) => productionApp.close()))
    .rejects.toThrow(/MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS.*production/);
});

it('reconciles a retrospective cancelled outcome without reopening excess obligations', async () => {
  const { day, path, medication } = await setup();
  let reduced: DayPlan = (await api.put(path + '/days/' + date).send({
    ...write(day), kind: 'medication', medicationId: medication.id, value: { ...medicationInput, requiredCount: 1 },
  }).expect(200)).body;
  const cancelled = reduced.obligations.find(({ status }) => status === 'cancelled')!;
  const pending = reduced.obligations.find(({ status }) => status === 'pending')!;
  reduced = (await api.put(schedule(reduced) + '/doses/' + pending.id + '/pin').send({
    ...write(reduced), pinnedAt: date + 'T09:00:00Z',
  }).expect(200)).body;
  const retrospective = {
    ...given(reduced, date + 'T08:00:00Z'), ...reason, acknowledgeCancellation: true,
  };
  await api.post(events(cancelled.id)).send(retrospective).expect(409)
    .expect(({ body }) => expect(body.code).toBe('pinned-cancellation'));
  await api.get(events(cancelled.id)).expect(200).expect(({ body }) => expect(body.events).toEqual([]));
  const recorded = (await api.post(events(cancelled.id)).send({
    ...retrospective, ...key(), confirmPinnedCancellation: true,
  }).expect(201)).body;
  expect((await current(day)).obligations.map(({ status }) => status).sort()).toEqual(['cancelled', 'given']);
  expect((await preview(await current(day))).result.status).toBe('optimal');
  await api.post(corrections(recorded.event.id)).send(outcome(await current(day), 'pending')).expect(201);
  expect((await current(day)).obligations.map(({ status }) => status).sort()).toEqual(['cancelled', 'pending']);
  await api.get(events(cancelled.id)).expect(200).expect(({ body }) => expect(body.events).toHaveLength(2));
});

it('records a delayed dose then an exact given, returns original retries and keeps history on reopen', async () => {
  const { day } = await setup();
  const approved = await apply(day);
  const dose = approved.obligations.find(({ currentPlannedAt }) => currentPlannedAt === date + 'T08:00:00.000Z')!;
  const path = events(dose.id);
  const delayedRequest = outcome(approved, 'delayed');
  const delayed = (await api.post(path).send(delayedRequest).expect(201)).body;
  expect(delayed.event).toMatchObject({ status: 'delayed', staffDisplayName: 'Fictional recorder', occurredAt: null });
  expect((await current(day)).scheduleStatus).toBe('needs-review');

  const input = { ...given(await current(day), date + 'T08:07:13.047+00:00'), ...reason };
  const before = Date.now();
  const recorded = (await api.post(path).send(input).expect(201)).body;
  expect(Date.parse(recorded.event.recordedAt)).toBeGreaterThanOrEqual(before);
  expect(recorded.event).toMatchObject({ kind: 'recorded', occurredAt: date + 'T08:07:13.047Z',
    plannedAt: dose.currentPlannedAt, supersedesEventId: delayed.event.id });
  expect(recorded.event.discrepancies).toContainEqual(expect.objectContaining({ ruleId: 'planned-time' }));
  await api.post(path).send(delayedRequest).expect(201, delayed);
  await api.post(path).send({ ...input, reason: 'Different reason' }).expect(409);
  await api.post(path).send(outcome(await current(day), 'missed')).expect(409);
  const regenerated = await apply(await current(day));
  expect(regenerated.scheduleStatus).toBe('approved');
  expect(regenerated.obligations.find(({ id }) => id === dose.id)).toMatchObject({
    status: 'given', originalScheduledAt: dose.originalScheduledAt, currentPlannedAt: dose.currentPlannedAt,
  });
  await app.close();
  await open();
  await api.get(path).expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ ownerDay: { id: day.id, version: regenerated.version },
      obligation: { id: dose.id, status: 'given' }, effectiveEventId: recorded.event.id,
      events: [delayed.event, recorded.event] });
  });
  const missed = (await api.post(corrections(recorded.event.id)).send(outcome(regenerated, 'missed')).expect(201)).body;
  const restored = (await api.post(corrections(missed.event.id)).send({
    ...given(await current(day), recorded.event.occurredAt), ...reason,
  }).expect(201)).body;
  expect(restored.event).toMatchObject({ supersedesEventId: missed.event.id, occurredAt: recorded.event.occurredAt });
  await api.get(path).expect(200).expect(({ body }) => {
    expect(body.effectiveEventId).toBe(restored.event.id);
    expect(body.events).toEqual([delayed.event, recorded.event, missed.event, restored.event]);
  });
});

it('serializes concurrent writes and only corrects the current event, including to pending', async () => {
  const { day, path, medication } = await setup();
  const [first, second] = day.obligations;
  const firstPath = events(first!.id);
  const input = outcome(day, 'missed');
  const [recorded, duplicate, competing] = await Promise.all([
    api.post(firstPath).send(input),
    api.post(firstPath).send(input),
    api.post(events(second!.id)).send(outcome(day, 'refused')),
  ]);
  // Either competing request can win the connection queue.
  expect([recorded.status, duplicate.status, competing.status].sort()).toEqual(
    competing.status === 201 ? [201, 409, 409] : [201, 201, 409],
  );
  if (competing.status === 201) expect(competing.body.event.status).toBe('refused');
  else expect(recorded.body).toEqual(duplicate.body);
  const missed = competing.status === 201
    ? (await api.post(firstPath).send(outcome(await current(day), 'missed')).expect(201)).body
    : recorded.body;
  if (competing.status !== 201) await api.post(events(second!.id)).send(outcome(await current(day), 'refused')).expect(201);
  const resolved = await current(day);
  expect(resolved.obligations.map(({ status }) => status)).toEqual(['missed', 'refused']);
  expect((await preview(resolved)).result.assignments).toEqual([]);

  const reduce = { kind: 'medication', value: { ...medicationInput, requiredCount: 1 }, medicationId: medication.id };
  await api.put(path + '/days/' + date).send({ ...write(resolved), ...reduce }).expect(409);
  const correctionInput = { ...write(resolved), status: 'pending' };
  const corrected = (await api.post(corrections(missed.event.id)).send(correctionInput).expect(201)).body;
  expect(corrected.event).toMatchObject({ status: 'pending', kind: 'correction', supersedesEventId: missed.event.id });
  await api.post(corrections(missed.event.id)).send(correctionInput).expect(201, corrected);
  const reopened = await current(day);
  await api.post(corrections(missed.event.id)).send(outcome(reopened, 'delayed')).expect(409)
    .expect(({ body }) => expect(body.code).toBe('event-superseded'));
  await api.put(path + '/days/' + date).send({ ...write(reopened), ...reduce }).expect(200)
    .expect(({ body }) => expect(body.obligations.map(({ status }: { status: string }) => status)).toEqual(['cancelled', 'refused']));
  await api.get(firstPath).expect(200).expect(({ body }) => expect(body.events).toEqual([missed.event, corrected.event]));
});

it('keeps cross-date actuals in history without changing the receiving day plan', async () => {
  const { day, path, medication } = await setup({ ...medicationInput, requiredCount: 1, dailyMaximum: 3 }, undefined, 'America/Los_Angeles');
  const owner = await apply(day);
  const tomorrow = await createDay(path, next);
  const receiving: DayPlan = (await api.put(path + '/days/' + next).send({ ...write(tomorrow),
    kind: 'medication', medicationId: medication.id, value: { ...medicationInput, requiredCount: 1, dailyMaximum: 1 } }).expect(200)).body;
  const approved = await apply(receiving);
  const stale = await preview(approved);
  const dosePath = events(owner.obligations[0]!.id);
  const actual = next + 'T16:03:02.123Z';
  const data = { ...given(await current(owner), actual), ...reason };
  await api.post(dosePath).send({ ...data, ...context(receiving) }).expect(409)
    .expect(({ body }) => expect(body.receivingDays).toContainEqual(expect.objectContaining({ date: next, version: approved.version })));
  const first = (await api.post(dosePath).send({ ...data, ...context(approved) }).expect(201)).body;
  expect(first.event).toMatchObject({ occurredAt: actual, receivingDate: next });
  expect((await current(owner)).givenAtByObligation).toEqual({ [owner.obligations[0]!.id]: actual });
  expect(first.event.discrepancies.map(({ ruleId }: { ruleId: string }) => ruleId)).not.toContain('daily-maximum');
  const receivingAfter = await current(approved);
  expect(receivingAfter.givenAtByObligation).toBeUndefined();
  expect(receivingAfter).toMatchObject({ version: approved.version, scheduleStatus: 'approved', obligations: approved.obligations });
  expect(receivingAfter.receivedAdministrations).toMatchObject([{ eventId: first.event.id, occurredAt: actual, ownerDayId: owner.id }]);
  const summaries = '/api/patient-day-summaries?date=' + next;
  await api.get(summaries).expect(200).expect(({ body }) => {
    expect(body[0].day.receivedAdministrations).toEqual([{ obligationId: owner.obligations[0]!.id }]);
  });
  const regenerated: DayPlan = (await api.post(schedule(approved) + '/schedule-apply')
    .send({ ...write(receivingAfter), proposalId: stale.id }).expect(200)).body;
  expect(regenerated.obligations).toEqual(approved.obligations);
  expect((await preview(await current(owner))).result.assignments).toEqual([]);

  const corrected = (await api.post(corrections(first.event.id)).send({
    ...outcome(await current(owner), 'refused'), ...context(regenerated),
  }).expect(201)).body;
  expect(corrected.event.occurredAt).toBeNull();
  expect((await current(regenerated)).receivedAdministrations).toEqual([]);
  await api.get(summaries).expect(200).expect(({ body }) => {
    expect(body[0].day.receivedAdministrations).toEqual([]);
  });

});

it('counts carried-in actuals in receiving-day discrepancies and rereads them after corrections', async () => {
  const { day: owner, path } = await setup({ ...medicationInput, requiredCount: 1, dailyMaximum: 1, minIntervalMinutes: 60 });
  const receiving = await createDay(path, next);
  const carryPath = events(owner.obligations[0]!.id);
  const carry = (await api.post(carryPath).send({
    ...given(owner, next + 'T08:00:00Z'), ...context(receiving),
  }).expect(201)).body;
  expect((await current(receiving)).receivedAdministrations).toMatchObject([{ eventId: carry.event.id }]);

  const receivingPath = events(receiving.obligations[0]!.id);
  const input = given(receiving, next + 'T08:30:00Z');
  const recorded = (await api.post(receivingPath).send(input).expect(201)).body;
  expect(recorded.event.discrepancies.map(({ ruleId }: { ruleId: string }) => ruleId))
    .toEqual(['daily-maximum', 'minimum-interval']);

  await api.post(corrections(carry.event.id)).send({
    ...outcome(await current(owner), 'missed'), ...context(await current(receiving)),
  }).expect(201);
  const corrected = (await api.post(corrections(recorded.event.id)).send({
    ...given(await current(receiving), next + 'T08:45:00Z'),
  }).expect(201)).body;
  expect(corrected.event.discrepancies).toEqual([]);
  await api.post(receivingPath).send(input).expect(201, recorded);
  await api.get(receivingPath).expect(200)
    .expect(({ body }) => expect(body.events).toEqual([recorded.event, corrected.event]));
});

it('uses receiving-day separation rules for an already recorded carried-in dose', async () => {
  const rules = { ...medicationInput, requiredCount: 1, dailyMaximum: 1 };
  const { day: owner, path, medication } = await setup(rules);
  const other = (await api.post('/api/medications').send({ ...rules, name: 'Fictional B' }).expect(201)).body;
  const receivingPath = path + '/days/' + next;
  const draft = await createDay(path, next);
  const updated = (await api.put(receivingPath).send({
    ...write(draft), kind: 'medication', medicationId: medication.id,
    value: { ...rules, separations: [{ medicationId: other.id, minimumMinutes: 60 }] },
  }).expect(200)).body;
  const receiving: DayPlan = (await api.put(receivingPath).send({
    ...write(updated), kind: 'medication', medicationId: other.id,
  }).expect(200)).body;
  await api.post(events(owner.obligations[0]!.id)).send({
    ...given(owner, next + 'T08:00:00Z'), ...context(receiving),
  }).expect(201);

  const otherDose = receiving.obligations.find(({ medication }) => medication.medicationId === other.id)!;
  await api.post(events(otherDose.id)).send(given(receiving, next + 'T08:30:00Z')).expect(201)
    .expect(({ body }) => expect(body.event.discrepancies.map(({ ruleId }: { ruleId: string }) => ruleId)).toEqual(['pair-separation']));
});

it('counts actuals on a receiving date before that day has been created', async () => {
  const { day } = await setup({ ...medicationInput, dailyMaximum: 2, minIntervalMinutes: 60 });
  const [first, second] = day.obligations;
  const expectedReceivingDays = [{ date: next, version: null }];
  const carried = (await api.post(events(first!.id)).send({
    ...given(day, next + 'T08:00:00Z'), expectedReceivingDays,
  }).expect(201)).body;
  const correction = (await api.post(corrections(carried.event.id)).send({
    ...given(await current(day), next + 'T08:15:00Z'), expectedReceivingDays,
  }).expect(201)).body;
  expect(correction.event.discrepancies.map(({ ruleId }: { ruleId: string }) => ruleId)).not.toContain('minimum-interval');
  const recorded = (await api.post(events(second!.id)).send({
    ...given(await current(day), next + 'T08:30:00Z'), expectedReceivingDays,
  }).expect(201)).body;
  expect(recorded.event.discrepancies.map(({ ruleId }: { ruleId: string }) => ruleId)).toEqual(['minimum-interval']);
});

it('rejects a new record or correction submitted from a stale day after patient archival', async () => {
  const { day, path } = await setup();
  const [first, second] = day.obligations;
  const input = outcome(day, 'missed');
  const firstPath = events(first!.id);
  const recorded = (await api.post(firstPath).send(input).expect(201)).body;
  const stale = await current(day);
  await api.post(path + '/archive').send({ ...key(), expectedVersion: stale.patientVersion }).expect(200);

  const secondPath = events(second!.id);
  await api.post(secondPath).send(outcome(stale, 'missed')).expect(409);
  await api.post(corrections(recorded.event.id)).send(outcome(stale, 'refused')).expect(409);
  await api.post(firstPath).send(input).expect(201, recorded);
  await api.get(firstPath).expect(200)
    .expect(({ body }) => expect(body.events).toEqual([recorded.event]));
  await api.get(secondPath).expect(200)
    .expect(({ body }) => expect(body.events).toEqual([]));
  expect((await current(day)).version).toBe(stale.version);
});

it('uses exact elapsed time for remaining placements and drops the corrected planned anchor', async () => {
  const { day } = await setup({ ...medicationInput, minIntervalMinutes: 60 }, { start: '08:00', end: '10:00' });
  const approved = await apply(day);
  const first = approved.obligations.find(({ currentPlannedAt }) => currentPlannedAt === date + 'T08:00:00.000Z')!;
  const recorded = (await api.post(events(first.id)).send({
    ...given(approved, date + 'T08:30:00.001Z'), ...reason,
  }).expect(201)).body;
  const remaining = (await preview(await current(approved))).result;
  expect(remaining.assignments).toEqual([expect.objectContaining({ scheduledAt: date + 'T10:00:00.000Z' })]);
  await api.post(corrections(recorded.event.id)).send(outcome(await current(approved), 'refused')).expect(201);
  const regenerated = await apply(await current(approved));
  expect(regenerated.obligations.find(({ id }) => id === first.id)).toMatchObject({
    status: 'refused', originalScheduledAt: date + 'T08:00:00.000Z', currentPlannedAt: date + 'T08:00:00.000Z',
  });
});


it('stores structured discrepancies for exact window, meeting, pin, fixed and spacing violations', async () => {
  const { day, path } = await setup({
    ...medicationInput, requiredCount: 3, dailyMaximum: 3, fixedTimes: ['08:00'], minIntervalMinutes: 20,
    maxIntervalMinutes: 80, allowedWindows: [{ start: '08:00', end: '10:00' }],
  }, { start: '08:00', end: '11:00' });
  const first = day.obligations[0]!;
  const other = (await api.post('/api/medications').send({
    ...medicationInput, name: 'Fictional B', requiredCount: 1, dailyMaximum: 1,
    separations: [{ medicationId: first.medication.medicationId, minimumMinutes: 20 }],
  }).expect(201)).body;
  let revision: DayPlan = (await api.put(path + '/days/' + date).send({
    ...write(day), kind: 'medication', medicationId: other.id,
  }).expect(200)).body;
  revision = (await api.put(schedule(day) + '/doses/' + first.id + '/pin').send({
    ...write(revision), pinnedAt: date + 'T08:00:00Z',
  }).expect(200)).body;
  const meeting = (await api.post('/api/meetings').send({ name: 'Fictional meeting', startTime: '11:00', durationMinutes: 20 }).expect(201)).body;
  revision = (await api.put(path + '/days/' + date).send({
    ...write(revision), kind: 'meeting', meetingId: meeting.id,
  }).expect(200)).body;
  const afterSecond = (await api.post(events(day.obligations[1]!.id)).send({
    ...given(revision, date + 'T09:00:00Z'), ...reason,
  }).expect(201)).body;
  const afterThird = (await api.post(events(day.obligations[2]!.id)).send({
    ...given(await current(day), date + 'T11:01:00Z'), ...reason,
  }).expect(201)).body;
  const alternate = revision.obligations.find(({ medication }) => medication.medicationId === other.id)!;
  await api.post(events(alternate.id)).send({ ...given(await current(day), date + 'T11:02:00Z'), ...reason }).expect(201);
  const latest = await current(day);
  const input = given(latest, date + 'T11:00:00.001Z');
  const dosePath = events(first.id);
  await api.post(dosePath).send({ ...input, occurredAt: date + 'T11:00:00.0001Z' }).expect(400);
  await api.post(dosePath).send({ ...input, occurredAt: date + 'T11:00Z' }).expect(400);
  await api.post(dosePath).send({ ...input, recordedAt: date + 'T11:00:00Z' }).expect(400);
  expect((await current(day)).version).toBe(latest.version);
  await api.get(dosePath).expect(200).expect(({ body }) => expect(body.events).toEqual([]));
  const recorded = (await api.post(dosePath).send(input).expect(201)).body;
  expect(recorded.event.discrepancies.map(({ ruleId }: { ruleId: string }) => ruleId).sort()).toEqual([
    'clinic-window', 'fixed-time', 'maximum-interval', 'medication-window', 'meeting', 'minimum-interval', 'pair-separation', 'pinned-time',
  ]);
  expect(recorded.event.reason).toBeNull();
  expect(afterSecond.event.occurredAt).toBe(date + 'T09:00:00.000Z');
  expect(afterThird.event.occurredAt).toBe(date + 'T11:01:00.000Z');
});

it('requires acknowledgement before recording a cancelled obligation', async () => {
  const { day, path, medication } = await setup();
  const [first, second] = day.obligations;
  const delayed = (await api.post(events(first!.id)).send(outcome(day, 'delayed')).expect(201)).body;
  const cancelled: DayPlan = (await api.put(path + '/days/' + date).send({
    ...write(await current(day)), kind: 'medication', medicationId: medication.id, value: null,
  }).expect(200)).body;
  expect(cancelled.obligations.map(({ status }) => status)).toEqual(['cancelled', 'cancelled']);
  await api.post(events(first!.id)).send({ ...given(cancelled, date + 'T08:00:00Z'), ...reason }).expect(409);
  await api.post(corrections(delayed.event.id)).send({ ...given(cancelled, date + 'T08:00:00Z'), ...reason }).expect(409);
  const corrected = (await api.post(corrections(delayed.event.id)).send({
    ...given(cancelled, date + 'T08:00:00Z'), ...reason, acknowledgeCancellation: true,
  }).expect(201)).body;
  expect(corrected.event).toMatchObject({ status: 'given', kind: 'correction', supersedesEventId: delayed.event.id });
  await api.post(events(second!.id)).send({ ...outcome(await current(day), 'delayed'), acknowledgeCancellation: true }).expect(409);
  const secondGiven = (await api.post(events(second!.id)).send({
    ...given(await current(day), date + 'T09:00:00Z'), acknowledgeCancellation: true,
  }).expect(201)).body;
  expect(secondGiven.event.reason).toBeNull();
  await api.post(corrections(secondGiven.event.id)).send(outcome(await current(day), 'pending')).expect(201);
  expect((await current(day)).obligations.map(({ status }) => status)).toEqual(['given', 'cancelled']);
  await api.get(events(second!.id)).expect(200).expect(({ body }) => {
    expect(body.events.map(({ status }: { status: string }) => status)).toEqual(['given', 'pending']);
    expect(body.effectiveEventId).toBeNull();
  });
});

it('checks the receiving revision for a cross-date record and preserves independent day edits', async () => {
  const { day, path } = await setup({ ...medicationInput, requiredCount: 1 }, undefined, 'America/Los_Angeles');
  const dosePath = events(day.obligations[0]!.id);
  const input = { ...given(day, next + 'T16:00:00Z'), ...reason };
  await api.post(dosePath).send(input).expect(409).expect(({ body }) => {
    expect(body.receivingDays).toEqual([{ date: next, version: null }]);
  });
  const newlyCreated = await createDay(path, next);
  await api.post(dosePath).send({ ...input, expectedReceivingDays: [{ date: next, version: null }] }).expect(409);
  const edited: DayPlan = (await api.put(path + '/days/' + next).send({
    ...write(newlyCreated), kind: 'window', value: { start: '08:30', end: '10:00' },
  }).expect(200)).body;
  await api.post(dosePath).send({ ...input, ...context(newlyCreated) }).expect(409);
  expect((await current(day)).version).toBe(day.version);
  await api.get(dosePath).expect(200).expect(({ body }) => expect(body.events).toEqual([]));
  await api.post(dosePath).send({ ...input, ...context(edited) }).expect(201);
  expect((await current(edited)).version).toBe(edited.version);
  await api.get(dosePath).expect(200).expect(({ body }) => expect(body.events).toHaveLength(1));
});

it('keeps approved and historical planned times through the ledger migration and enforces append-only rows', async () => {
  const { day, path } = await setup({ ...medicationInput, requiredCount: 1 });
  const approved = await apply(day);
  const nextDay = await apply(await createDay(path, next));
  await api.put(path + '/days/' + next).send({
    ...write(nextDay), kind: 'window', value: { start: '08:30', end: '10:00' },
  }).expect(200);
  const legacyConnection = app.get(DataSource);
  // The legacy fixture predates schedule activity.
  await legacyConnection.query('DELETE FROM patient_schedule_activity');
  await rollBackTo(legacyConnection, ScheduleProposals1795564800002.name);
  await app.close();
  await open();
  const upgraded = await current(day);
  expect(upgraded).toMatchObject({ scheduleStatus: 'approved', version: approved.version, obligations: approved.obligations });
  expect((await current(nextDay)).scheduleStatus).toBe('needs-review');
  const dosePath = events(approved.obligations[0]!.id);
  const recorded = (await api.post(dosePath).send(given(upgraded, approved.obligations[0]!.currentPlannedAt!)).expect(201)).body;
  const connection = app.get(DataSource);
  await expect(connection.query('UPDATE administration_event SET reason = ? WHERE id = ?', ['rewrite', recorded.event.id]))
    .rejects.toThrow('Administration history is append-only');
  await expect(connection.query('DELETE FROM administration_event WHERE id = ?', [recorded.event.id]))
    .rejects.toThrow('Administration history is append-only');
  await api.get(dosePath).expect(200).expect(({ body }) => expect(body.events).toEqual([recorded.event]));
});

it('preserves existing days and proposals through the adjustment migration and reloads the applied resume time', async () => {
  const { day } = await setup();
  const legacy = await preview(day);
  await rollBackTo(app.get(DataSource), ZeroRequiredMedicationCount1795564800005.name);
  await app.close();
  await open();

  expect(await current(day)).toEqual(day);
  const approved: DayPlan = (await api.post(schedule(day) + '/schedule-apply')
    .send({ ...write(day), proposalId: legacy.id }).expect(200)).body;
  expect(approved.scheduleFrom).toBeNull();
  const scheduleFrom = date + 'T08:17:00.000Z';
  const adjusted = (await api.post(schedule(day) + '/schedule-preview')
    .send({ ...write(approved), scheduleFrom }).expect(201)).body;
  await app.close();
  await open();
  expect(await current(day)).toEqual(approved);

  const saved = (await api.post(schedule(day) + '/schedule-apply')
    .send({ ...write(approved), proposalId: adjusted.id }).expect(200)).body;
  expect(saved.scheduleFrom).toBe(scheduleFrom);
  await app.close();
  await open();
  expect(await current(day)).toEqual(saved);
  expect(await app.get(DataSource).query('PRAGMA foreign_key_check')).toEqual([]);
});

it('preserves a correction chain and discrepancies when upgrading the populated ledger', async () => {
  const { day } = await setup();
  const approved = await apply(day);
  const [first, second] = approved.obligations;
  const dosePath = events(first!.id);
  const givenEvent = (await api.post(dosePath).send({ ...given(approved, date + 'T07:45:00Z'), ...reason }).expect(201)).body.event;
  expect(givenEvent.discrepancies).toContainEqual(expect.objectContaining({ ruleId: 'clinic-window' }));
  const previousConnection = app.get(DataSource);
  await previousConnection.query('DELETE FROM patient_schedule_activity');
  await omitSnapshotsFromLegacyFixture(previousConnection);
  await rollBackTo(previousConnection, MealReplacementRequests1795564800012.name);
  const correctionId = randomUUID();
  await previousConnection.query(`
    INSERT INTO administration_event (
      id, obligation_id, sequence, kind, status, planned_at, recorded_at, staff_display_name, reason, supersedes_event_id
    ) SELECT ?, obligation_id, 2, 'correction', 'missed', planned_at, recorded_at, staff_display_name, reason, id
      FROM administration_event WHERE id = ?
  `, [correctionId, givenEvent.id]);
  await previousConnection.query("UPDATE dose_obligation SET status = 'missed' WHERE id = ?", [first!.id]);
  await previousConnection.runMigrations();
  const before = (await api.get(dosePath).expect(200)).body;
  expect(before.events[1]).toMatchObject({ id: correctionId, supersedesEventId: givenEvent.id });
  await api.get('/api/staff/handoff/corrections').query({ since: date + 'T00:00:00Z' }).expect(200)
    .expect(({ body }) => expect(body).toMatchObject([{ id: correctionId, medicationName: null, strengthForm: null }]));
  await api.get('/api/patients/' + day.patientId + '/activity').expect(200).expect(({ body }) => {
    expect(body.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: givenEvent.id, medicationName: null }),
      expect.objectContaining({ id: correctionId, medicationName: null }),
    ]));
  });
  await rollBackTo(previousConnection, AdministrationLedger1795564800003.name);

  await app.close();
  await open();

  await api.get(dosePath).expect(200, before);
  const migrationConnection = app.get(DataSource);
  await rollBackTo(migrationConnection, AdministrationLedger1795564800003.name);
  await migrationConnection.runMigrations();
  await api.get(dosePath).expect(401);
  expect(await migrationConnection.query('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
  await app.close();
  await open();

  await api.get(dosePath).expect(200, before);
  const connection = app.get(DataSource);
  expect(await connection.query('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
  expect(await connection.query('PRAGMA foreign_key_check')).toEqual([]);
  expect(await connection.query('SELECT id, sequence FROM administration_event WHERE obligation_id = ? ORDER BY sequence', [first!.id]))
    .toEqual([{ id: givenEvent.id, sequence: 1 }, { id: correctionId, sequence: 2 }]);
  await expect(connection.query('UPDATE administration_event SET reason = ? WHERE id = ?', ['rewrite', givenEvent.id]))
    .rejects.toThrow('Administration history is append-only');
  await expect(connection.query('DELETE FROM administration_event WHERE id = ?', [correctionId]))
    .rejects.toThrow('Administration history is append-only');
  await expect(connection.query('DELETE FROM administration_discrepancy WHERE event_id = ?', [givenEvent.id]))
    .rejects.toThrow('Administration history is append-only');
  await expect(connection.query(`
    INSERT INTO administration_event (
      id, obligation_id, sequence, kind, status, recorded_at, staff_display_name, supersedes_event_id
    ) SELECT ?, obligation_id, 3, 'correction', 'refused', recorded_at, '', id FROM administration_event WHERE id = ?
  `, [randomUUID(), givenEvent.id])).rejects.toThrow('Invalid administration predecessor');
  await api.post(events(second!.id)).send({ ...write(await current(day)), status: 'refused' }).expect(201)
    .expect(({ body }) => expect(body.event).toMatchObject({ staffDisplayName: '', reason: null }));
  await omitSnapshotsFromLegacyFixture(connection);
  await rollBackTo(connection, OptionalAdministrationDetails1795564800004.name);
  await expect(connection.undoLastMigration()).rejects.toThrow('CHECK constraint failed');
  await connection.runMigrations();
  expect(await connection.query('PRAGMA foreign_key_check')).toEqual([]);
  expect(await connection.query('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
  await app.close();
  await open();

  await api.get(dosePath).expect(200, { ...before, ownerDay: { ...before.ownerDay, version: before.ownerDay.version + 1 } });
});

it('reads correction history across midnight by recorded time with staff-only access and owning dose context', async () => {
  const { day, path, medication } = await setup();
  const [dose, otherDose] = day.obligations;
  const endpoint = '/api/staff/handoff/corrections';
  const query = { since: date + 'T23:30:00+00:00' };
  const apiWithoutSession = request(app.getHttpServer());
  const patient = (await api.get(path).expect(200)).body;
  const patientSession = request.agent(app.getHttpServer());
  await patientSession.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);

  const record = (await api.post(events(dose!.id)).send(given(day, date + 'T09:00:00Z')).expect(201)).body.event;
  const previous = (await api.post(corrections(record.id))
    .send(outcome(await current(day), 'refused')).expect(201)).body.event;
  vi.setSystemTime(new Date(date + 'T23:30:00Z'));
  const first = (await api.post(corrections(previous.id))
    .send(outcome(await current(day), 'missed')).expect(201)).body.event;
  vi.setSystemTime(new Date(next + 'T01:00:00Z'));
  const second = (await api.post(corrections(first.id))
    .send(outcome(await current(day), 'pending')).expect(201)).body.event;
  await api.post(events(otherDose!.id)).send(outcome(await current(day), 'missed')).expect(201);

  const editedRules = { ...medicationInput, name: 'Updated medication', strengthForm: 'Updated form' };
  await api.put(path + '/days/' + date).send({
    ...write(await current(day)), kind: 'medication', medicationId: medication.id, value: editedRules,
  }).expect(200);
  expect((await current(day)).obligations.find(({ id }) => id === dose!.id)?.medication.rules).toMatchObject(editedRules);

  await api.get(endpoint).query(query).expect(200).expect(({ body }) => expect(body).toEqual([
    { id: second.id, obligationId: dose!.id, patientId: day.patientId, patientName: 'Fictional patient', dayDate: date,
      medicationName: 'Fictional A', strengthForm: 'Example form', ordinal: 1,
      previousStatus: 'missed', previousOccurredAt: null, status: 'pending', occurredAt: null, recordedAt: next + 'T01:00:00.000Z' },
    { id: first.id, obligationId: dose!.id, patientId: day.patientId, patientName: 'Fictional patient', dayDate: date,
      medicationName: 'Fictional A', strengthForm: 'Example form', ordinal: 1,
      previousStatus: 'refused', previousOccurredAt: null, status: 'missed', occurredAt: null, recordedAt: date + 'T23:30:00.000Z' },
  ]));
  await api.get(endpoint).query({ since: next + 'T01:00:00Z' }).expect(200)
    .expect(({ body }) => expect(body.map(({ id }: { id: string }) => id)).toEqual([second.id]));
  await api.get(endpoint).query({ since: next + 'T02:00:00Z' }).expect(400);
  await api.get(endpoint).query({ since: date }).expect(400);
  await apiWithoutSession.get(endpoint).query(query).expect(401);
  await patientSession.get(endpoint).query(query).expect(403);

  const connection = app.get(DataSource);
  await connection.query('DELETE FROM patient_schedule_activity');
  await rollBackTo(connection, CorrectionMedicationSnapshot1795564800013.name);
  await expect(connection.undoLastMigration()).rejects.toThrow('Correction medication snapshots cannot be represented');
  await connection.runMigrations();
  await api.get(endpoint).query(query).expect(200).expect(({ body }) => expect(body[0]).toMatchObject({
    id: second.id, medicationName: 'Fictional A', strengthForm: 'Example form',
  }));
});
