import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DayPlan, MedicationInput, MyDay } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import * as administrationReads from '../src/administrations/administration.reads';
import { idempotentWrite } from '../src/database/versioned-write';
import { myDayChanges } from '../src/days/my-day-changes';
import { DoseObligationEntity } from '../src/days/day.entities';
import { readNotificationCandidates } from '../src/notifications/notification-candidates';
import { PatientEntity } from '../src/patients/patient.entities';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/main';
import { staffSession } from './staff-session';

const date = '2099-01-02';
const timezone = 'America/Los_Angeles';
const dayUrl = '/api/me/day';
const key = () => ({ idempotencyKey: randomUUID() });
const write = (expectedVersion: number) => ({ ...key(), expectedVersion });
let app: Awaited<ReturnType<typeof createApp>>;

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  app = await createApp(':memory:');
  await app.init();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await app.close();
});

it('requires sign-in to read the patient day', async () => {
  const response = await request(app.getHttpServer()).get(dayUrl);
  expect(response.status).toBe(401);
  const staff = await staffSession(app);
  await staff.get(dayUrl).expect(403);
});

it('keeps a marked change private when the transaction rolls back', async () => {
  const database = app.get(DataSource);
  const notify = vi.fn();
  const subscription = myDayChanges(database).subscribe(notify);
  try {
    await expect(idempotentWrite(database, 'rollback-test', key(), async (_, changed) => {
      changed(randomUUID());
      throw new Error('Rollback');
    })).rejects.toThrow('Rollback');
    expect(notify).not.toHaveBeenCalled();
  } finally {
    subscription.unsubscribe();
  }
});

it('streams committed changes only to the affected patient and closes the stream on logout', async () => {
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const url = 'http://127.0.0.1:' + port + dayUrl + '/events';
  const staff = await staffSession(app);
  await request(app.getHttpServer()).get(dayUrl + '/events').expect(401);
  await staff.get(dayUrl + '/events').expect(403);
  const login = async (name: string) => {
    const { body: patient } = await staff.post('/api/patients')
      .send({ password: 'test', ...key(), name, medicationWindow: null }).expect(201);
    const { headers } = await request(app.getHttpServer()).post('/api/auth/login')
      .send({ username: patient.username, password: 'test' }).expect(200);
    const cookie = (headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    return { patient, cookie };
  };
  const first = await login('Stream Patient One');
  const second = await login('Stream Patient Two');
  const controller = new AbortController();
  const open = async (cookie: string, query = '') => {
    const stream = await fetch(url + query, { headers: { cookie }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
    expect(stream.status).toBe(200);
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    expect(stream.headers.get('cache-control')).toContain('no-store');
    return stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  };
  try {
    const own = await open(first.cookie, '?patientId=' + second.patient.id);
    const other = await open(second.cookie);
    const nextEvent = async (reader: typeof own) => {
      let text = '';
      while (!/event: changed\n[^]*?\n\n/.test(text)) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('Stream closed before a change arrived.');
        text += chunk.value;
      }
      return text;
    };
    let otherChanged = false;
    const otherEvent = nextEvent(other).then((event) => { otherChanged = true; return event; });
    void otherEvent.catch(() => undefined);
    const path = '/api/patients/' + first.patient.id;
    const input = { ...write(1), name: first.patient.name, medicationWindow: { start: '08:00', end: '10:00' } };
    await staff.put(path).send({ ...input, expectedVersion: 99 }).expect(409);
    await staff.put(path).send(input).expect(200);
    const event = await nextEvent(own);
    expect(event).toMatch(/event: changed\r?\n(?:id: \d+\r?\n)?data: \r?\n/);
    expect(event).not.toContain(first.patient.id);
    await staff.put(path).send(input).expect(200);
    expect(otherChanged).toBe(false);
    await staff.put('/api/clinic-settings').send({ timezone, medicationWindow: input.medicationWindow }).expect(200);
    await otherEvent;
    await request(app.getHttpServer()).post('/api/auth/logout').set('Cookie', first.cookie).expect(204);
    const remainingEvents = async (reader: typeof own) => {
      let tail = '';
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) tail += chunk.value;
      return tail.match(/event: changed/g) ?? [];
    };
    expect(await remainingEvents(own)).toHaveLength(1);
    await request(app.getHttpServer()).get(dayUrl + '/events').set('Cookie', first.cookie).expect(401);
    await staff.post('/api/patients/' + second.patient.id + '/archive').send(write(1)).expect(200);
    expect(await remainingEvents(other)).toHaveLength(0);
    await request(app.getHttpServer()).get(dayUrl + '/events').set('Cookie', second.cookie).expect(401);
  } finally {
    controller.abort();
  }
});

it('returns only the signed-in patient’s clinic day, publishing fresh approved slots and effective recorded outcomes', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(date + 'T17:00:00.000Z'));
  const staff = await staffSession(app);
  await staff.put('/api/clinic-settings').send({ timezone, medicationWindow: { start: '08:00', end: '10:00' } }).expect(200);
  const { body: patient } = await staff.post('/api/patients')
    .send({ password: 'test', ...key(), name: 'Fictional patient', medicationWindow: null }).expect(201);
  const { body: other } = await staff.post('/api/patients')
    .send({ password: 'test', ...key(), name: 'Other person', medicationWindow: null }).expect(201);
  const medicationFields = { name: 'Fictional medication', strengthForm: 'Example form', doseInstructions: 'Example directions' };
  const { body: medication } = await staff.post('/api/medications').send({
    ...medicationFields, requiredCount: 2, dailyMaximum: 2, allowedWindows: [], fixedTimes: ['08:00', '10:00'],
    minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  } satisfies MedicationInput).expect(201);
  const { body: meeting } = await staff.post('/api/meetings')
    .send({ name: 'Fictional meeting', startTime: '09:00', durationMinutes: 20 }).expect(201);
  const patientPath = '/api/patients/' + patient.id;
  const otherPath = '/api/patients/' + other.id;
  await staff.put(otherPath + '/meetings/' + date).send({ ...write(1), meetingId: meeting.id }).expect(200);
  const { body: otherDay } = await staff.post(otherPath + '/days/' + date).send(key()).expect(201);
  const { body: otherProposal } = await staff.post('/api/days/' + otherDay.id + '/schedule-preview').send(write(otherDay.version)).expect(201);
  await staff.post('/api/days/' + otherDay.id + '/schedule-apply').send({ ...write(otherDay.version), proposalId: otherProposal.id }).expect(200);

  const session = request.agent(app.getHttpServer());
  await session.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  const unavailable = { date, timezone, scheduleStatus: 'unavailable', items: [] };
  await session.get(dayUrl).query({ patientId: other.id, date: '2099-01-03' }).expect(200, unavailable);
  await staff.get(patientPath + '/days/' + date).expect(404);

  await staff.put(patientPath + '/regimen/' + date).send({ ...write(1), medicationId: medication.id }).expect(200);
  await staff.put(patientPath + '/meetings/' + date).send({ ...write(2), meetingId: meeting.id }).expect(200);
  const { body: draft } = await staff.post(patientPath + '/days/' + date).send(key()).expect(201);
  const path = '/api/days/' + draft.id;
  // The day's events stay visible while it isn't approved, without its planned dose times.
  const groupItem = { kind: 'meeting', id: (draft as DayPlan).meetings[0]!.id, name: 'Fictional meeting', scheduledAt: date + 'T17:00:00.000Z', durationMinutes: 20 };
  const unpublished = { ...unavailable, dayId: draft.id, unavailableReason: 'staff-updating', items: [groupItem] };
  // Recorded doses sort among the events by their planned or actual time.
  const holding = (dose: object) => ({ ...unpublished, items: [dose, groupItem] });
  const { body: proposal } = await staff.post(path + '/schedule-preview').send(write(draft.version)).expect(201);
  await session.get(dayUrl).expect(200, unpublished);
  const { body: approved } = await staff.post(path + '/schedule-apply')
    .send({ ...write(draft.version), proposalId: proposal.id }).expect(200);
  const [first, second] = (approved as DayPlan).obligations.toSorted((a, b) => a.ordinal - b.ordinal);
  const { manager } = app.get(DataSource);
  const activePatient = await manager.findOneByOrFail(PatientEntity, { id: patient.id });
  const at = (time: string) => Date.parse(`${date}T${time}:00.000Z`);
  const candidates = (time: string) => readNotificationCandidates(manager, activePatient, at(time));
  const timing = async (time: string) => (await candidates(time)).map(({ kind, dueAt, expiresAt }) => ({ kind, dueAt, expiresAt }));

  expect(await timing('15:49')).toEqual([]);
  expect(await timing('15:50')).toEqual([{ kind: 'medication', dueAt: at('15:50'), expiresAt: at('16:00') }]);
  const doseTarget = { dayId: draft.id, date, itemId: first!.id, scheduledAt: date + 'T16:00:00.000Z' };
  expect(await candidates('15:50')).toMatchObject([{ body: 'Your next medication time is 8:00 AM.', target: doseTarget }]);
  const ready = await candidates('16:00');
  expect(ready).toMatchObject([{
    kind: 'ready', dueAt: at('16:00'), expiresAt: at('16:02'),
    body: 'Your medication scheduled for 8:00 AM is ready now.', target: doseTarget,
  }]);
  expect(await candidates('16:01')).toEqual(ready);
  expect(await timing('16:02')).toEqual([]);
  expect(await timing('16:50')).toEqual([{ kind: 'group', dueAt: at('16:50'), expiresAt: at('17:00') }]);
  expect(await candidates('16:50')).toMatchObject([{ body: 'Your event starts at 9:00 AM.' }]);
  expect(await timing('17:00')).toEqual([]);
  expect(await timing('17:45')).toEqual([{ kind: 'closing', dueAt: at('17:45'), expiresAt: at('18:00') }]);
  const closingAndDose = await candidates('17:50');
  expect(closingAndDose.map(({ kind }) => kind).sort()).toEqual(['closing', 'medication']);
  expect(await candidates('17:55')).toEqual(closingAndDose);
  expect(JSON.stringify(closingAndDose)).not.toMatch(/fictional|example/i);
  expect(await timing('18:00')).toEqual([]);

  now.mockReturnValue(Date.parse('2099-01-03T00:15:00.000Z'));
  const firstSlot = { kind: 'medication', id: first!.id, ...medicationFields, scheduledAt: date + 'T16:00:00.000Z' };
  const { body: visible } = await session.get(dayUrl).expect('Cache-Control', 'no-store').expect(200);
  expect(await candidates('16:50')).toMatchObject([{ target: {
    dayId: draft.id, date, itemId: visible.items[1].id, scheduledAt: date + 'T17:00:00.000Z',
  } }]);
  expect((await candidates('17:45'))[0]?.target).toBeUndefined();
  expect(visible).toEqual({
    dayId: draft.id, date, timezone, scheduleStatus: 'approved', items: [
      { ...firstSlot, status: 'pending', occurredAt: null, windowEndAt: date + 'T18:00:00.000Z' },
      { kind: 'meeting', id: expect.any(String), name: 'Fictional meeting', scheduledAt: date + 'T17:00:00.000Z', durationMinutes: 20 },
      { ...firstSlot, id: second!.id, scheduledAt: date + 'T18:00:00.000Z', status: 'pending', occurredAt: null, windowEndAt: date + 'T18:00:00.000Z' },
    ],
  });

  const medicationSnapshot = JSON.stringify(first!.medication);
  const recorded = vi.spyOn(administrationReads, 'readRecordedAdministrations').mockResolvedValue([
    { id: 'scheduled', medication: medicationSnapshot, status: 'given', scheduledAt: date + 'T16:15:00.000Z', occurredAt: date + 'T18:15:00.000Z', ownerDate: date },
    { id: 'actual-only', medication: medicationSnapshot, status: 'given', scheduledAt: null, occurredAt: date + 'T16:30:00.000Z', ownerDate: date },
    { id: 'untimed', medication: medicationSnapshot, status: 'refused', scheduledAt: null, occurredAt: null, ownerDate: date },
  ]);
  const { body: ordered } = await session.get(dayUrl).expect(200);
  expect(ordered.items.map((item: { id: string; kind: string }) => item.kind === 'meeting' ? 'meeting' : item.id))
    .toEqual([first!.id, 'scheduled', 'actual-only', 'meeting', second!.id, 'untimed']);
  expect(ordered.items[1]).toMatchObject({ status: 'given', scheduledAt: date + 'T16:15:00.000Z', occurredAt: date + 'T18:15:00.000Z' });
  expect(ordered.items[2]).toMatchObject({ status: 'given', scheduledAt: null, occurredAt: date + 'T16:30:00.000Z' });
  recorded.mockRestore();

  const { body: eveningGroup } = await staff.post('/api/meetings')
    .send({ name: 'Evening Group', startTime: '18:00', durationMinutes: 30 }).expect(201);
  await staff.put(patientPath + '/meetings/' + date).send({ ...write(3), meetingId: eveningGroup.id }).expect(200);
  const { body: pendingRefresh } = await staff.get(patientPath + '/days/' + date).expect(200);
  expect(pendingRefresh).toMatchObject({
    scheduleStatus: 'approved', needsRefresh: true, refreshReview: {
      changes: [{ kind: 'meeting', before: null, after: { meetingId: eveningGroup.id } }],
    },
  });
  await session.get(dayUrl).expect(200, visible);
  expect(await candidates('15:50')).toMatchObject([{ kind: 'medication' }]);
  expect(await candidates('16:50')).toMatchObject([{ kind: 'group' }]);
  expect(await readNotificationCandidates(manager, activePatient, Date.parse('2099-01-03T01:50:00Z'))).toEqual([]);

  const { medicationId, rules } = first!.medication;
  const regimenPath = patientPath + '/regimen/' + date;
  await staff.put(regimenPath).send({ ...write(4), medicationId, value: { ...rules, doseInstructions: 'Changed directions' } }).expect(200);
  expect(await candidates('17:50')).toEqual([]);
  expect(await candidates('16:00')).toEqual([]);
  expect.soft((await session.get(dayUrl).expect(200)).body).toEqual(unpublished);
  await staff.put(regimenPath).send({ ...write(5), medicationId, value: rules }).expect(200);
  const changedTimezone = 'America/Phoenix';
  const timezoneAlias = 'US/Pacific';
  const medicationWindow = { start: '08:00', end: '10:00' };
  await staff.put('/api/clinic-settings').send({ timezone: changedTimezone, medicationWindow }).expect(409);
  await staff.put('/api/clinic-settings').send({ timezone: timezoneAlias, medicationWindow }).expect(200);
  await session.get(dayUrl).expect(200, { ...visible, timezone: timezoneAlias });
  await staff.put('/api/clinic-settings').send({ timezone, medicationWindow }).expect(200);
  await session.get(dayUrl).expect(200, visible);

  const occurredAt = date + 'T16:17:00.000Z';
  const { body: saved } = await staff.post('/api/doses/' + first!.id + '/events')
    .send({ ...write(approved.version), status: 'given', occurredAt, reason: 'Private note', staffDisplayName: 'Staff identity' })
    .expect(201);
  await session.get(dayUrl).expect(200, holding({ ...firstSlot, status: 'given', occurredAt, windowEndAt: null }));
  expect(await candidates('16:00')).toEqual([]);
  await staff.put('/api/clinic-settings').send({ timezone: timezoneAlias, medicationWindow }).expect(200);
  await session.get(dayUrl).expect(200, {
    ...holding({ ...firstSlot, status: 'given', occurredAt, windowEndAt: null }), timezone: timezoneAlias,
  });
  await staff.put('/api/clinic-settings').send({ timezone, medicationWindow }).expect(200);

  const { body: refused } = await staff.post('/api/events/' + saved.event.id + '/corrections')
    .send({ ...write(saved.ownerDayVersion), status: 'refused', reason: 'Private correction' }).expect(201);
  await session.get(dayUrl).expect(200, holding({ ...firstSlot, status: 'refused', occurredAt: null, windowEndAt: null }));

  const receivingDate = '2099-01-03';
  const receivedAt = receivingDate + 'T08:17:00.000Z';
  now.mockReturnValue(Date.parse(receivingDate + 'T08:20:00.000Z'));
  const nextStaff = await staffSession(app);
  await nextStaff.post('/api/events/' + refused.event.id + '/corrections').send({
    ...write(refused.ownerDayVersion), status: 'given', occurredAt: receivedAt,
    expectedReceivingDays: [{ date: receivingDate, version: null }],
  }).expect(201);
  await session.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  await session.get(dayUrl).expect(200, {
    ...unavailable, date: receivingDate, items: [{ ...firstSlot, status: 'given', occurredAt: receivedAt, windowEndAt: null, ownerDate: date }],
  });
  await nextStaff.get(patientPath + '/days/' + receivingDate).expect(404);
});

// Each case leaves the clinic day with a delayed dose whose planned time has not been reviewed.
it.each([
  'a changed medication', 'a changed day window', 'a changed clinic window', 'a changed patient window', 'a pin',
  'a day not generated', 'a different timezone', 'no day',
])('keeps events and recorded doses, and no planned time, during a review: %s', async (change) => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(date + 'T16:30:00.000Z'));
  const staff = await staffSession(app);
  const medicationWindow = { start: '08:00', end: '18:00' };
  await staff.put('/api/clinic-settings').send({ timezone, medicationWindow }).expect(200);
  const rules: MedicationInput = {
    name: 'Fictional medication', strengthForm: '', doseInstructions: '', requiredCount: 2, dailyMaximum: 2,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  };
  const { body: medication } = await staff.post('/api/medications').send({ ...rules, fixedTimes: ['09:00', '15:00'] }).expect(201);
  const { body: meeting } = await staff.post('/api/meetings')
    .send({ name: 'Fictional meeting', startTime: '11:00', durationMinutes: 20 }).expect(201);
  const create = async (name: string, meetingName: string, meetingId: string) => {
    const { body: patient } = await staff.post('/api/patients')
      .send({ password: 'test', ...key(), name, medicationWindow: null }).expect(201);
    const path = '/api/patients/' + patient.id;
    await staff.put(path + '/regimen/' + date).send({ ...write(1), medicationId: medication.id }).expect(200);
    await staff.put(path + '/meetings/' + date).send({ ...write(2), meetingId }).expect(200);
    const { body: draft } = await staff.post(path + '/days/' + date).send(key()).expect(201);
    return { patient, path, draft: draft as DayPlan };
  };
  const { patient, path, draft } = await create('Fictional patient', 'Fictional meeting', meeting.id);
  const { body: privateMeeting } = await staff.post('/api/meetings')
    .send({ name: 'Other private meeting', startTime: '12:00', durationMinutes: 20 }).expect(201);
  await create('Other person', 'Other private meeting', privateMeeting.id);

  const approve = async (version: number): Promise<DayPlan> => {
    const { body: proposal } = await staff.post('/api/days/' + draft.id + '/schedule-preview').send(write(version)).expect(201);
    return (await staff.post('/api/days/' + draft.id + '/schedule-apply')
      .send({ ...write(version), proposalId: proposal.id }).expect(200)).body;
  };
  const generated = change !== 'a day not generated' && change !== 'no day';
  let day = generated ? await approve(draft.version) : draft;
  const [delayed, later] = day.obligations.toSorted((a, b) => a.ordinal - b.ordinal);
  const { body: saved } = await staff.post('/api/doses/' + delayed!.id + '/events')
    .send({ ...write(day.version), status: 'delayed' }).expect(201);
  let version: number = saved.ownerDayVersion;

  const session = request.agent(app.getHttpServer());
  await session.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  const { manager } = app.get(DataSource);
  const withheld: string[] = [];
  const reminderTimes = [Date.parse(date + 'T18:50:00Z')];
  // Reload the patient, as the reminder service does, so a changed patient window counts.
  const reminders = async () => {
    const active = await manager.findOneByOrFail(PatientEntity, { id: patient.id });
    return (await Promise.all(reminderTimes.map((at) => readNotificationCandidates(manager, active, at)))).flat();
  };
  if (generated) {
    // Approve again, so only the change under test withholds the delayed dose's new planned time.
    day = await approve(version);
    version = day.version;
    withheld.push(...day.obligations.map(({ currentPlannedAt }) => currentPlannedAt!));
    const planned = day.obligations.find(({ id }) => id === delayed!.id)!;
    expect(planned).toMatchObject({ status: 'delayed', currentPlannedAt: expect.any(String) });
    const { body: before } = await session.get(dayUrl).expect(200);
    expect(before.scheduleStatus).toBe('approved');
    expect(before.items).toContainEqual(expect.objectContaining({
      id: delayed!.id, status: 'delayed', scheduledAt: planned.currentPlannedAt,
    }));
    reminderTimes.push(Date.parse(planned.currentPlannedAt!) - 10 * 60_000);
    expect((await reminders()).map(({ kind }) => kind)).toEqual(expect.arrayContaining(['group', 'medication']));
  }

  if (change === 'a changed medication') {
    await staff.put(path + '/regimen/' + date).send({
      ...write(patient.version + 2), medicationId: medication.id, value: { ...rules, fixedTimes: ['09:00', '16:00'] },
    }).expect(200);
  } else if (change === 'a changed day window') {
    await staff.put(path + '/days/' + date)
      .send({ ...write(version), kind: 'window', value: { start: '08:30', end: '18:00' } }).expect(200);
  } else if (change === 'a changed clinic window') {
    await staff.put('/api/clinic-settings').send({ timezone, medicationWindow: { start: '08:30', end: '18:00' } }).expect(200);
  } else if (change === 'a changed patient window') {
    await staff.put(path)
      .send({ ...write(patient.version + 2), name: patient.name, medicationWindow: { start: '08:30', end: '18:00' } }).expect(200);
  } else if (change === 'a pin') {
    await staff.put('/api/days/' + day.id + '/doses/' + later!.id + '/pin')
      .send({ ...write(version), pinnedAt: date + 'T23:30:00.000Z' }).expect(200);
  } else if (change === 'a different timezone') {
    await app.get(DataSource).query('UPDATE clinic_settings SET timezone = ?', ['America/Phoenix']);
  } else if (change === 'no day') {
    // Yesterday's delayed dose stays on yesterday, and nothing is made up for today.
    now.mockReturnValue(Date.parse('2099-01-03T16:30:00.000Z'));
  }

  // The clock may have moved to the next day, which needs a new sign-in.
  await session.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  const { body } = await session.get(dayUrl).expect(200);
  const hasEvents = change !== 'a different timezone' && change !== 'no day';
  expect(body.scheduleStatus).toBe('unavailable');
  expect(body.unavailableReason).toBe(hasEvents ? 'staff-updating' : undefined);
  expect(body.items).toEqual([
    ...(hasEvents ? [{
      kind: 'meeting', id: expect.any(String), name: 'Fictional meeting',
      scheduledAt: date + 'T19:00:00.000Z', durationMinutes: 20,
    }] : []),
    ...(change === 'no day' ? [] : [{
      kind: 'medication', id: delayed!.id, name: rules.name, strengthForm: '', doseInstructions: '',
      status: 'delayed', scheduledAt: null, occurredAt: null, windowEndAt: null,
    }]),
  ]);
  const response = JSON.stringify(body);
  for (const time of withheld) expect(response).not.toContain(time);
  expect(response).not.toContain('Other');
  expect(await reminders()).toEqual([]);
});

it('uses stable IDs for single meetings and targets each repeated meeting at the correct offset', async () => {
  const date = '2026-11-01';
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(date + 'T07:05:00Z'));
  const staff = await staffSession(app);
  await staff.put('/api/clinic-settings').send({ timezone, medicationWindow: { start: '00:00', end: '22:00' } }).expect(200);
  const { body: patient } = await staff.post('/api/patients').send({ password: 'test', ...key(), name: 'Demo patient', medicationWindow: null }).expect(201);
  const patientPath = '/api/patients/' + patient.id;
  for (const [index, startTime] of ['00:30', '01:30'].entries()) {
    const { body: meeting } = await staff.post('/api/meetings').send({ name: startTime, startTime, durationMinutes: 10 }).expect(201);
    await staff.put(patientPath + '/meetings/' + date).send({ ...write(index + 1), meetingId: meeting.id }).expect(200);
  }
  const { body: draft } = await staff.post(patientPath + '/days/' + date).send(key()).expect(201);
  const path = '/api/days/' + draft.id;
  const { body: proposal } = await staff.post(path + '/schedule-preview').send(write(draft.version)).expect(201);
  const { body: approved } = await staff.post(path + '/schedule-apply')
    .send({ ...write(draft.version), proposalId: proposal.id }).expect(200);
  const single = (approved as DayPlan).meetings.find(({ rules }) => rules.startTime === '00:30');
  const repeated = (approved as DayPlan).meetings.find(({ rules }) => rules.startTime === '01:30');
  const session = request.agent(app.getHttpServer());
  await session.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  const { body } = await session.get(dayUrl).expect(200);
  const items = (body as MyDay).items;
  expect(items.map(({ id }) => id)).toEqual([single!.id, repeated!.id + '-07:00', repeated!.id + '-08:00']);
  const { manager } = app.get(DataSource);
  const activePatient = await manager.findOneByOrFail(PatientEntity, { id: patient.id });
  for (const [index, time] of ['07:20', '08:20', '09:20'].entries()) {
    const candidates = await readNotificationCandidates(manager, activePatient, Date.parse(`${date}T${time}:00Z`));
    expect(candidates.map(({ target }) => target)).toEqual([{
      dayId: draft.id, date, itemId: items[index]!.id, scheduledAt: items[index]!.scheduledAt,
      ...(index > 0 && { meetingAssignmentId: repeated!.id }),
    }]);
  }
});

it('uses each dose’s effective window and keeps reminders crossing clinic midnight', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(date + 'T17:00:00Z'));
  const staff = await staffSession(app);
  await staff.put('/api/clinic-settings').send({ timezone, medicationWindow: { start: '00:00', end: '22:00' } }).expect(200);
  const { body: patient } = await staff.post('/api/patients')
    .send({ password: 'test', ...key(), name: 'Demo patient', medicationWindow: null }).expect(201);
  const patientPath = '/api/patients/' + patient.id;
  const makeMedication = async (name: string, time: string, windows: MedicationInput['allowedWindows'], version: number) => {
    const { body } = await staff.post('/api/medications').send({
      name, strengthForm: '', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
      fixedTimes: [time], allowedWindows: windows, minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
    } satisfies MedicationInput).expect(201);
    await staff.put(patientPath + '/regimen/' + date).send({ ...write(version), medicationId: body.id }).expect(200);
  };
  await makeMedication('Example Morning', '10:00', [{ start: '09:00', end: '10:10' }, { start: '10:05', end: '10:30' }], 1);
  await makeMedication('Example Midnight', '00:00', [], 2);
  await makeMedication('Example Short', '11:00', [{ start: '10:56', end: '11:01' }], 3);
  const { body: draft } = await staff.post(patientPath + '/days/' + date).send(key()).expect(201);
  const path = '/api/days/' + draft.id;
  const { body: proposal } = await staff.post(path + '/schedule-preview').send(write(draft.version)).expect(201);
  await staff.post(path + '/schedule-apply').send({ ...write(draft.version), proposalId: proposal.id }).expect(200);

  const { manager } = app.get(DataSource);
  const activePatient = await manager.findOneByOrFail(PatientEntity, { id: patient.id });
  const reminders = (time: string) => readNotificationCandidates(manager, activePatient, Date.parse(`${date}T${time}:00Z`));
  expect(await reminders('07:50')).toMatchObject([{ kind: 'medication', expiresAt: Date.parse(date + 'T08:00:00Z') }]);
  expect(await reminders('18:10')).toEqual([]);
  expect(await reminders('18:15')).toMatchObject([{
    kind: 'closing', expiresAt: Date.parse(date + 'T18:30:00Z'), body: 'Your medication window closes at 10:30 AM.',
  }]);
  expect(await reminders('18:30')).toEqual([]);
  expect((await reminders('18:55')).map(({ kind }) => kind)).toEqual(['medication']);
  expect((await reminders('18:56')).map(({ kind }) => kind).sort()).toEqual(['closing', 'medication']);

  const session = request.agent(app.getHttpServer());
  await session.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  const { body } = await session.get(dayUrl).expect(200);
  expect(body.items).toMatchObject([
    { name: 'Example Midnight', windowEndAt: '2099-01-03T06:00:00.000Z' },
    { name: 'Example Morning', windowEndAt: `${date}T18:30:00.000Z` },
    { name: 'Example Short', windowEndAt: `${date}T19:01:00.000Z` },
  ]);

  await manager.update(DoseObligationEntity, { id: body.items[2].id }, { status: 'delayed' });
  expect((await reminders('18:56')).map(({ kind }) => kind).sort()).toEqual(['closing', 'medication']);
  expect((await reminders('19:00')).find(({ kind }) => kind === 'ready')).toMatchObject({
    id: `ready:${body.items[2].id}:${Date.parse(`${date}T19:00:00Z`)}`,
    expiresAt: Date.parse(`${date}T19:01:00Z`), body: 'Your medication scheduled for 11:00 AM is ready now.',
  });
  expect(await reminders('19:01')).toEqual([]);
  await manager.update(DoseObligationEntity, { id: body.items[2].id }, { status: 'refused' });
  expect(await reminders('18:56')).toEqual([]);
  expect(await reminders('19:00')).toEqual([]);
});
