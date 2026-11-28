import { randomUUID } from 'node:crypto';
import type { AssignedMeeting, DayPlan, Medication, Patient, ScheduleProposal, StaffMember } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/main';
import { staffSession } from './staff-session';
import { MutationReceiptEntity } from '../src/database/versioned-write';
import { PatientEntity, PatientMeetingRevisionEntity } from '../src/patients/patient.entities';
import { StaffMemberEntity } from '../src/requests/request.entities';
import { ClinicSettingsEntity } from '../src/settings/clinic-settings.entity';

const settings = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const localDate = '2026-11-26';
const testTime = '2026-11-27T07:00:00Z';
const key = () => ({ idempotencyKey: randomUUID() });
let app: Awaited<ReturnType<typeof createApp>> | undefined;

async function open(development: boolean, environment = 'development') {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', development ? '1' : undefined);
  app = await createApp(':memory:');
  await app.init();
  return environment === 'development' ? staffSession(app) : request(app.getHttpServer());
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it.each([[false, 'development'], [true, 'test']] as const)('keeps debug endpoints unavailable with flag %s in %s', async (flag, env) => {
  const api = await open(flag, env);
  await api.post('/api/debug/seed-medications').expect(404);
  await api.post('/api/debug/seed-meetings').expect(404);
  await api.post('/api/debug/seed-patient').expect(404);
  await api.post('/api/debug/seed-dylan-heyes').expect(404);
  await api.post('/api/debug/seed-austin-rob-chad').expect(404);
  await api.post('/api/debug/seed-staff').expect(404);
  await api.post('/api/debug/seed-demo-clinic').expect(404);
  await api.post('/api/debug/seed-overnight-handoff').expect(404);
  await api.delete('/api/debug/database').expect(404);
});

it('seeds the Dylan Heyes fixture from an empty database and preserves edits on repeat', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  const path = '/api/debug/seed-dylan-heyes';
  await request(app!.getHttpServer()).post(path).expect(401);
  await Promise.all([api.post(path).expect(204), api.post(path).expect(204)]);
  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  expect(patients).toHaveLength(1);
  const patient = patients[0]!;
  const medicationWindow = { start: '06:00', end: '23:00' };
  expect(patient).toMatchObject({ name: 'Dylan Heyes', username: 'dylan.heyes', archivedAt: null, medicationWindow });
  const patientPath = '/api/patients/' + patient.id;
  const dayPath = patientPath + '/days/' + localDate;
  const { body: day }: { body: DayPlan } = await api.get(dayPath).expect(200);
  expect(day).toMatchObject({ scheduleStatus: 'draft', medicationWindow, windowSource: 'patient' });
  const common = {
    strengthForm: '', doseInstructions: '', maxIntervalMinutes: null, allowedWindows: [], separations: [],
  };
  expect(day.medications.map(({ rules, regimenStartAt }) => ({ ...rules, regimenStartAt })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { ...common, name: 'Hydroxyzine', requiredCount: 4, dailyMaximum: 4, minIntervalMinutes: 240, fixedTimes: [], regimenStartAt: null },
    { ...common, name: 'Muscle Relaxer', requiredCount: 4, dailyMaximum: 4, minIntervalMinutes: 240, fixedTimes: [], regimenStartAt: null },
    { ...common, name: 'Naltrexone', requiredCount: 1, dailyMaximum: 1, minIntervalMinutes: null, fixedTimes: ['21:00'], regimenStartAt: null },
  ]);
  const recurring = [
    ['Breakfast', '07:00', 30], ['Morning Group 1', '09:00', 60], ['Morning Group 2', '10:30', 60], ['Lunch', '12:00', 30],
    ['Afternoon Group 1', '13:00', 60], ['Afternoon Group 2', '14:30', 60], ['Dinner', '16:30', 30], ['Evening Group', '19:00', 60],
  ];
  const eventRules = ({ rules }: AssignedMeeting) => [rules.name, rules.startTime, rules.durationMinutes];
  const byTime = (a: (string | number)[], b: (string | number)[]) => String(a[1]).localeCompare(String(b[1]));
  expect(day.meetings.map(eventRules).sort(byTime)).toEqual(recurring);
  expect(day.meetings.every(({ source }) => source === 'patient')).toBe(true);
  const saturday = '2026-11-28';
  const { body: weekend }: { body: DayPlan } = await api.post(patientPath + '/days/' + saturday).send(key()).expect(201);
  expect(weekend.meetings.map(eventRules).sort(byTime)).toEqual([
    ['Breakfast', '07:00', 30], ['Lunch', '12:00', 30], ['Dinner', '16:30', 30],
  ]);
  await api.get(patientPath + '/meetings/' + localDate).expect(200).expect(({ body }) => {
    expect(body.meetings.map(eventRules).sort(byTime)).toEqual(recurring);
  });
  await api.put(patientPath).send({ ...key(), expectedVersion: patient.version, name: 'Edited seed', medicationWindow: null }).expect(200);
  await api.post(path).expect(204);
  await api.get(patientPath).expect(200).expect(({ body }) => expect(body.name).toBe('Edited seed'));
  await api.get(dayPath).expect(200).expect(({ body }) => expect(body.version).toBe(day.version));
  await api.get('/api/patients').expect(200).expect(({ body }) => expect(body).toHaveLength(1));
});

it('keeps an existing active Dylan Heyes untouched', async () => {
  const api = await open(true);
  const { body: existing }: { body: Patient } = await api.post('/api/patients')
    .send({ password: 'test', ...key(), name: 'Dylan Heyes', medicationWindow: null }).expect(201);
  await api.post('/api/debug/seed-dylan-heyes').expect(204);
  await api.get('/api/patients').expect(200).expect(({ body }) => expect(body).toEqual([existing]));
  await api.get('/api/medications').expect(200).expect(({ body }) => expect(body).toEqual([]));
});

it('seeds Austin, Rob, and Chad with their draft days and login credentials, preserving edits on repeat', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  const path = '/api/debug/seed-austin-rob-chad';
  const server = app!.getHttpServer();
  await api.put('/api/clinic-settings').send(settings).expect(200);
  await request(server).post(path).expect(401);
  await Promise.all([api.post(path).expect(204), api.post(path).expect(204)]);

  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  expect(patients.map(({ name, username }) => [name, username])).toEqual([
    ['Austin', 'austin'], ['Chad', 'chad'], ['Rob', 'rob'],
  ]);
  const [austin, rob, chad] = ['austin', 'rob', 'chad'].map((username) => patients.find((patient) => patient.username === username)!);
  for (const { username } of patients) {
    const patientApi = request.agent(server);
    await patientApi.post('/api/auth/login').send({ username, password: 'test' }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ username, role: 'patient' }));
    await patientApi.post(path).expect(403);
  }

  const dayFor = async (patient: Patient) => (await api.get('/api/patients/' + patient.id + '/days/' + localDate).expect(200)).body as DayPlan;
  const [austinDay, robDay, chadDay] = await Promise.all([dayFor(austin!), dayFor(rob!), dayFor(chad!)]);
  for (const day of [austinDay, robDay]) {
    expect(day).toMatchObject({ scheduleStatus: 'draft', medicationWindow: { start: '06:00', end: '22:00' }, windowSource: 'patient' });
  }
  const regimen = (day: DayPlan) => Object.fromEntries(day.medications.map(({ rules }) => [rules.name, rules]));
  const fourDaily = { requiredCount: 4, dailyMaximum: 4, minIntervalMinutes: 240 };
  expect(regimen(austinDay)).toEqual({
    Hydroxyzine: expect.objectContaining(fourDaily),
    'Muscle Relaxer': expect.objectContaining(fourDaily),
    Mediprol: expect.objectContaining({ requiredCount: 2, dailyMaximum: 2, allowedWindows: [
      { start: '08:00', end: '10:00' }, { start: '20:00', end: '22:00' },
    ] }),
  });
  expect(regimen(robDay)).toEqual({
    Lucinipro: expect.objectContaining({ requiredCount: 1, dailyMaximum: 1, allowedWindows: [
      { start: '06:00', end: '08:00' },
    ] }),
  });
  const { body: proposal }: { body: ScheduleProposal } = await api.post('/api/days/' + austinDay.id + '/schedule-preview')
    .send({ ...key(), expectedVersion: austinDay.version }).expect(201);
  expect(proposal.result.assignments).toHaveLength(10);
  const mediprol = austinDay.medications.find(({ rules }) => rules.name === 'Mediprol')!;
  const mediprolTimes = proposal.result.assignments.filter(({ medicationId }) => medicationId === mediprol.medicationId)
    .map(({ localTime }) => localTime).sort();
  expect(mediprolTimes).toHaveLength(2);
  expect(mediprolTimes[0]! >= '08:00' && mediprolTimes[0]! <= '10:00').toBe(true);
  expect(mediprolTimes[1]! >= '20:00' && mediprolTimes[1]! <= '22:00').toBe(true);

  await api.post('/api/debug/seed-dylan-heyes').expect(204);
  const { body: existing }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const dylan = existing.find(({ username }) => username === 'dylan.heyes')!;
  const dylanDay = await dayFor(dylan);
  expect(chad!.medicationWindow).toEqual(dylan.medicationWindow);
  expect(chadDay).toMatchObject({ scheduleStatus: 'draft', medicationWindow: dylanDay.medicationWindow });
  expect(regimen(chadDay)).toEqual(regimen(dylanDay));
  for (const day of [austinDay, robDay, chadDay]) expect(day.meetings.map(({ rules }) => rules).sort((a, b) => a.name.localeCompare(b.name)))
    .toEqual(dylanDay.meetings.map(({ rules }) => rules).sort((a, b) => a.name.localeCompare(b.name)));

  const patientPath = '/api/patients/' + austin!.id;
  const { body: edited }: { body: Patient } = await api.put(patientPath)
    .send({ ...key(), expectedVersion: austin!.version, name: 'Edited Austin', medicationWindow: null }).expect(200);
  await api.post(path).expect(204);
  await api.get(patientPath).expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ name: 'Edited Austin', medicationWindow: null, version: edited.version });
  });
  await request(server).post('/api/auth/login').send({ username: 'austin', password: 'test' }).expect(200);
  await api.get('/api/patients').expect(200).expect(({ body }) => expect(body).toHaveLength(4));
});

it('backfills earlier fixture receipts once and leaves existing days for reviewed refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  const path = '/api/debug/seed-austin-rob-chad';
  await api.post(path).expect(204);
  const patients: Patient[] = (await api.get('/api/patients').expect(200)).body;
  const austin = patients.find(({ username }) => username === 'austin')!;
  const rob = patients.find(({ username }) => username === 'rob')!;
  const manager = app!.get(DataSource).manager;
  // Recreate pre-fix receipts and draft snapshots, which had no assigned events.
  for (const patient of [austin, rob]) {
    await manager.delete(PatientMeetingRevisionEntity, { patientId: patient.id });
    await manager.query('DELETE FROM day_meeting WHERE day_id IN (SELECT id FROM day_plan WHERE patient_id = ?)', [patient.id]);
  }
  for (const username of ['austin', 'rob', 'chad']) {
    await manager.update(MutationReceiptEntity, { key: 'debug:seed-' + username }, { request: JSON.stringify([localDate]) });
  }
  const historicalPath = '/api/patients/' + austin.id + '/days/2026-11-25';
  await api.post(historicalPath).send(key()).expect(201);
  const historical = (await api.get(historicalPath).expect(200)).body;
  const robDayPath = '/api/patients/' + rob.id + '/days/' + localDate;
  await manager.query("UPDATE day_plan SET schedule_status = 'published' WHERE patient_id = ?", [rob.id]);
  const publishedRows = await manager.query('SELECT * FROM day_plan WHERE patient_id = ?', [rob.id]);
  const chad = patients.find(({ username }) => username === 'chad')!;
  await manager.delete(PatientMeetingRevisionEntity, { patientId: chad.id });
  await manager.update(PatientEntity, { id: chad.id }, { archivedAt: new Date().toISOString() });
  await api.post(path).expect(204);
  expect(await manager.countBy(PatientMeetingRevisionEntity, { patientId: chad.id })).toBe(0);
  expect(await manager.query('SELECT * FROM day_plan WHERE patient_id = ?', [rob.id])).toEqual(publishedRows);
  await api.get(robDayPath).expect(200).expect(({ body }) => {
    expect(body.scheduleStatus).toBe('published');
    expect(body.meetings).toHaveLength(0);
  });
  await api.get(historicalPath).expect(200).expect(({ body }) => expect({ ...body, patientVersion: historical.patientVersion }).toEqual(historical));
  const patientPath = '/api/patients/' + austin.id;
  const defaultsPath = patientPath + '/meetings/' + localDate;
  const defaults = (await api.get(defaultsPath).expect(200)).body;
  expect(defaults.meetings).toHaveLength(8);
  const dayPath = patientPath + '/days/' + localDate;
  const before: DayPlan = (await api.get(dayPath).expect(200)).body;
  expect(before.meetings).toHaveLength(0);
  expect(before.needsRefresh).toBe(true);
  const refreshed = (await api.put(dayPath).send({ ...key(), expectedVersion: before.version, kind: 'refresh', baselineToken: before.refreshReview!.token }).expect(200)).body;
  expect(refreshed.meetings).toHaveLength(8);
  const removed = defaults.meetings[0];
  await api.put(defaultsPath).send({ ...key(), expectedVersion: defaults.version, meetingId: removed.meetingId, value: null }).expect(200);
  const afterRemoval = (await api.get(defaultsPath).expect(200)).body;
  const editedMeeting = afterRemoval.meetings[0];
  await api.put(defaultsPath).send({ ...key(), expectedVersion: afterRemoval.version, meetingId: editedMeeting.meetingId,
    value: { ...editedMeeting.rules, startTime: '11:15' } }).expect(200);
  const editedDefaults = (await api.get(defaultsPath).expect(200)).body;
  await api.put('/api/meetings/' + removed.meetingId).send({ ...removed.rules, name: 'Renamed fixture event' }).expect(200);
  const catalogBeforeRepeat = (await api.get('/api/meetings').expect(200)).body;
  await api.post(path).expect(204);
  await api.get('/api/meetings').expect(200, catalogBeforeRepeat);
  await api.get(defaultsPath).expect(200, editedDefaults);
  await api.get('/api/patients/' + rob.id + '/meetings/' + localDate).expect(200).expect(({ body }) => expect(body.meetings).toHaveLength(8));
});

it('preserves an existing account when a patient seed username is taken', async () => {
  const api = await open(true);
  const { body: existing }: { body: Patient } = await api.post('/api/patients')
    .send({ password: 'existing-secret', ...key(), name: 'Austin', medicationWindow: null }).expect(201);
  const path = '/api/debug/seed-austin-rob-chad';
  await api.post(path).expect(204);
  await api.post(path).expect(204);
  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  expect(patients.map(({ username }) => username).sort()).toEqual(['austin', 'austin2', 'chad', 'rob']);
  expect(patients).toContainEqual(existing);
  await request(app!.getHttpServer()).post('/api/auth/login').send({ username: 'austin', password: 'test' }).expect(401);
});

it('seeds the demo clinic for the clinic date and preserves changes across retries', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  const path = '/api/debug/seed-demo-clinic';
  await request(app!.getHttpServer()).post(path).expect(401);
  await api.post('/api/debug/seed-patient').expect(204);
  const { body: [original] }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const patientSession = request.agent(app!.getHttpServer());
  await patientSession.post('/api/auth/login').send({ username: original!.username, password: 'test' }).expect(200);
  await patientSession.post(path).expect(403);

  await Promise.all([api.post(path).expect(204), api.post(path).expect(204)]);
  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  expect(patients).toHaveLength(4);
  expect(patients).toContainEqual(original);
  const [avery, morgan, casey] = ['Demo Avery Reed', 'Demo Morgan Ellis', 'Demo Casey Brooks']
    .map((name) => patients.find((patient) => patient.name === name)!);
  const { body: averyDay }: { body: DayPlan } = await api.get(`/api/patients/${avery!.id}/days/${localDate}`).expect(200);
  expect(averyDay.meetings).toHaveLength(2);
  expect(averyDay.obligations.some(({ status, currentPlannedAt }) => status === 'pending' && currentPlannedAt)).toBe(true);
  const corrected = averyDay.obligations.find(({ status }) => status === 'refused')!;
  await api.get(`/api/doses/${corrected.id}/events`).expect(200).expect(({ body }) => {
    expect(body.events.map(({ kind, status }: { kind: string; status: string }) => [kind, status]))
      .toEqual([['recorded', 'missed'], ['correction', 'refused']]);
  });
  const { body: lateDay }: { body: DayPlan } = await api.get(`/api/patients/${morgan!.id}/days/${localDate}`).expect(200);
  const wakeAt = localDate + 'T19:30:00.000Z';
  expect(lateDay).toMatchObject({ scheduleStatus: 'approved', scheduleFrom: null });
  expect(lateDay.obligations.some(({ currentPlannedAt }) => currentPlannedAt && currentPlannedAt < wakeAt)).toBe(true);
  await api.post(`/api/days/${lateDay.id}/schedule-preview`).send({ ...key(), expectedVersion: lateDay.version, scheduleFrom: wakeAt })
    .expect(201).expect(({ body }) => {
      expect(body.result.assignments).toHaveLength(lateDay.obligations.length);
      expect(body.result.assignments.every(({ scheduledAt }: { scheduledAt: string }) => scheduledAt >= wakeAt)).toBe(true);
    });

  const { body: conflictDay }: { body: DayPlan } = await api.get(`/api/patients/${casey!.id}/days/${localDate}`).expect(200);
  expect(conflictDay.scheduleStatus).toBe('needs-review');
  await api.post(`/api/days/${conflictDay.id}/schedule-preview`)
    .send({ ...key(), expectedVersion: conflictDay.version }).expect(201)
    .expect(({ body }) => expect(body.result.status).toBe('infeasible'));

  const { body: requests } = await api.get('/api/staff/requests/all').expect(200);
  const openRequest = requests.find(({ meal }: { meal?: string }) => meal === 'Grilled Cheese');
  const lateRequest = requests.find(({ patientName }: { patientName: string }) => patientName === morgan!.name);
  expect(openRequest).toMatchObject({ patientName: avery!.name, status: 'sent' });
  expect(lateRequest).toMatchObject({ status: 'sent', message: expect.stringContaining('11:30 AM') });
  const patientPath = `/api/patients/${avery!.id}`;
  await api.put(patientPath).send({
    ...key(), expectedVersion: avery!.version, name: 'Edited demo patient', medicationWindow: avery!.medicationWindow,
  }).expect(200);
  await api.put(`/api/staff/requests/${openRequest.id}`).send({ status: 'in-progress' }).expect(200);
  await api.post(path).expect(204);
  await api.get(patientPath).expect(200).expect(({ body }) => expect(body.name).toBe('Edited demo patient'));
  await api.get('/api/patients').expect(200).expect(({ body }) => expect(body).toHaveLength(4));
  await api.get('/api/staff/requests/all').expect(200).expect(({ body }) => {
    expect(body).toHaveLength(2);
    expect(body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: openRequest.id, status: 'in-progress' }), lateRequest,
    ]));
  });
  await api.get(patientPath + '/days/' + localDate).expect(200).expect(({ body }) => expect(body.version).toBe(averyDay.version));
});

it('seeds a prior-day delay and a corrected administration received after midnight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  const path = '/api/debug/seed-overnight-handoff';
  await api.post(path).expect(204);
  const { body: [patient] }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const patientPath = `/api/patients/${patient!.id}`;
  const yesterday = '2026-11-25';
  const todayStart = localDate + 'T08:00:00.000Z';
  const { body: owner }: { body: DayPlan } = await api.get(patientPath + '/days/' + yesterday).expect(200);
  const dose = owner.obligations.find(({ status }) => status === 'given')!;
  expect(dose.currentPlannedAt).toBe(localDate + 'T05:30:00.000Z');
  const history = (await api.get(`/api/doses/${dose.id}/events`).expect(200)).body;
  expect(history.events).toEqual([
    expect.objectContaining({ kind: 'recorded', status: 'delayed', recordedAt: expect.stringMatching(/^2026-11-26T05:45:/) }),
    expect.objectContaining({ kind: 'recorded', status: 'given', occurredAt: localDate + 'T08:15:00.000Z', receivingDate: localDate }),
    expect.objectContaining({ kind: 'correction', status: 'given', occurredAt: localDate + 'T08:10:00.000Z', recordedAt: new Date(testTime).toISOString() }),
  ]);
  expect(history.events[2].supersedesEventId).toBe(history.events[1].id);
  await api.get(patientPath + '/days/' + localDate).expect(200).expect(({ body }) => {
    expect(body.receivedAdministrations).toEqual([expect.objectContaining({ obligationId: dose.id, ownerDayId: owner.id })]);
  });
  await api.get('/api/staff/handoff/corrections').query({ since: todayStart }).expect(200).expect(({ body }) => {
    expect(body).toEqual([expect.objectContaining({ patientId: patient!.id, dayDate: yesterday, obligationId: dose.id })]);
  });
  await api.post(path).expect(204);
  await api.get(`/api/doses/${dose.id}/events`).expect(200, history);
});

it('keeps the overnight receipt and correction on the DST change date before the preset times have elapsed', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-08T08:02:00Z'));
  const api = await open(true);
  await api.post('/api/debug/seed-overnight-handoff').expect(204);
  await api.get('/api/staff/handoff/corrections').query({ since: '2026-03-08T08:00:00Z' }).expect(200).expect(({ body }) => {
    expect(body).toEqual([expect.objectContaining({
      dayDate: '2026-03-07', previousOccurredAt: '2026-03-08T08:02:00.000Z',
      occurredAt: '2026-03-08T08:01:20.000Z', recordedAt: '2026-03-08T08:02:00.000Z',
    })]);
  });
});

it('keeps the six startup staff and existing accounts through repeated debug seeding', async () => {
  const api = await open(true);
  const server = app!.getHttpServer();
  const { body: patient }: { body: Patient } = await api.post('/api/patients')
    .send({ password: 'test', name: 'Test Doctor', medicationWindow: null, ...key() }).expect(201);
  const { body: staff }: { body: StaffMember } = await api.post('/api/staff')
    .send({ name: 'Test Nurse', jobTitle: 'Care coordinator', ...key() }).expect(201);
  expect(patient.username).toBe('testd');
  expect(staff.username).toBe('test.nurse2');
  const path = '/api/debug/seed-staff';
  await request(server).post(path).expect(401);
  const patientSession = request.agent(server);
  await patientSession.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  await patientSession.post(path).expect(403);
  const otherStaffSession = request.agent(server);
  await otherStaffSession.post('/api/auth/login').send({ username: staff.username, password: 'test' }).expect(200);

  const { body: records }: { body: StaffMember[] } = await api.get('/api/staff').expect(200);
  expect(records).toContainEqual(staff);
  const seeded = records.filter(({ id }) => id !== staff.id);
  expect(seeded.map(({ name, jobTitle, username }) => [name, jobTitle, username])).toEqual([
    ['Test Case Manager', 'Case Manager', 'test.case.manager'],
    ['Test Doctor', 'Doctor', 'test.doctor'],
    ['Test Kitchen', 'Kitchen', 'test.kitchen'],
    ['Test Nurse', 'Nurse', 'test.nurse'],
    ['Test Tech', 'Tech', 'test.tech'],
    ['Test Therapist', 'Therapist', 'test.therapist'],
  ]);
  await Promise.all([api.post(path).expect(204), otherStaffSession.post(path).expect(204)]);
  await api.get('/api/staff').expect(200, records);
  await api.get('/api/patients').expect(200, [patient]);

  const { body: accounts } = await api.get('/api/auth/accounts').expect(200);
  for (const { username, name, jobTitle } of seeded) {
    const identity = { username, name, jobTitle, role: 'staff' };
    expect(accounts).toContainEqual(identity);
    const account = request.agent(server);
    await account.post('/api/auth/login').send({ username, password: 'test' }).expect(200, identity);
    await account.get('/api/staff/requests').expect(200, []);
  }
});

it('seeds missing medications while preserving edited and archived entries across repeats', async () => {
  const api = await open(true);
  const { body: existing }: { body: Medication } = await api.post('/api/medications').send({
    name: ' hydroXYZine ', strengthForm: 'Edited', requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  }).expect(201);
  await api.post('/api/debug/seed-medications').expect(204);
  const { body: records }: { body: Medication[] } = await api.get('/api/medications').expect(200);
  const valium = records.find(({ name }) => name === 'Valium')!;
  expect(records).toHaveLength(6);
  expect(records).toContainEqual(existing);
  expect(records).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Mediprol', requiredCount: 2, dailyMaximum: 2, allowedWindows: [
      { start: '08:00', end: '10:00' }, { start: '20:00', end: '22:00' },
    ] }),
    expect.objectContaining({ name: 'Lucinipro', requiredCount: 1, dailyMaximum: 1, allowedWindows: [
      { start: '06:00', end: '08:00' },
    ] }),
  ]));
  expect(valium).toMatchObject({ requiredCount: 0, windowTimingPreference: 'prefer-start', allowedWindows: [
    { start: '06:00', end: '08:00' }, { start: '11:00', end: '13:00' },
    { start: '16:00', end: '18:00' }, { start: '20:00', end: '22:00' },
  ] });
  const { id: valiumId, archivedAt, ...valiumRules } = valium;
  await api.put('/api/medications/' + valiumId).send({ ...valiumRules, windowTimingPreference: 'any' }).expect(200);
  await api.post('/api/debug/seed-medications').expect(204);
  await api.get('/api/medications/' + valiumId).expect(200, { ...valiumRules, id: valiumId, archivedAt, windowTimingPreference: 'any' });
  await api.delete('/api/medications/' + valium.id).expect(204);
  const archived = (await api.get('/api/medications').expect(200)).body;
  await api.post('/api/debug/seed-medications').expect(204);
  await api.get('/api/medications').expect(200, archived);
});

it('seeds five meeting templates once and preserves edited and archived entries', async () => {
  const api = await open(true);
  await Promise.all([api.post('/api/debug/seed-meetings').expect(204), api.post('/api/debug/seed-meetings').expect(204)]);
  const { body: records } = await api.get('/api/meetings').expect(200);
  expect(records).toEqual([
    { id: expect.any(String), name: 'Afternoon Group 1', startTime: '13:00', durationMinutes: 60, weekdays: [1, 2, 3, 4, 5], archivedAt: null },
    { id: expect.any(String), name: 'Afternoon Group 2', startTime: '14:30', durationMinutes: 60, weekdays: [1, 2, 3, 4, 5], archivedAt: null },
    { id: expect.any(String), name: 'Evening Group', startTime: '19:00', durationMinutes: 60, weekdays: [1, 2, 3, 4, 5], archivedAt: null },
    { id: expect.any(String), name: 'Morning Group 1', startTime: '09:00', durationMinutes: 60, weekdays: [1, 2, 3, 4, 5], archivedAt: null },
    { id: expect.any(String), name: 'Morning Group 2', startTime: '10:30', durationMinutes: 60, weekdays: [1, 2, 3, 4, 5], archivedAt: null },
  ]);
  await api.put('/api/meetings/' + records[0].id).send({ name: 'afternoon GROUP 1', startTime: '13:15', durationMinutes: 45 }).expect(200);
  await api.delete('/api/meetings/' + records[1].id).expect(204);
  const existing = (await api.get('/api/meetings').expect(200)).body;
  await api.post('/api/debug/seed-meetings').expect(204);
  await api.get('/api/meetings').expect(200, existing);
});

it('seeds the fictional patient and a schedulable draft for the clinic’s local date', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);

  await Promise.all([api.post('/api/debug/seed-patient').expect(204), api.post('/api/debug/seed-patient').expect(204)]);
  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  expect(patients).toHaveLength(1);
  const patient = patients[0]!;
  expect(patient).toMatchObject({ name: 'John Doe', username: 'john.doe', archivedAt: null, medicationWindow: { start: '06:00', end: '22:00' } });
  const patientPath = '/api/patients/' + patient.id;
  const dayPath = patientPath + '/days/' + localDate;
  const { body: day }: { body: DayPlan } = await api.get(dayPath).expect(200);
  expect(day).toMatchObject({ scheduleStatus: 'draft', medicationWindow: patient.medicationWindow });
  expect(day.meetings.map(({ rules }) => rules.name).sort()).toEqual([
    'Afternoon Group 1', 'Afternoon Group 2', 'Evening Group', 'Morning Group 1', 'Morning Group 2',
  ]);
  expect(Object.fromEntries(day.medications.map(({ rules }) => [rules.name, rules.requiredCount]))).toEqual({
    Hydroxyzine: 4, 'Muscle Relaxer': 4, Valium: 2, Naltrexone: 1,
  });
  expect(day.obligations).toHaveLength(11);
  const valium = day.medications.find(({ rules }) => rules.name === 'Valium')!;
  expect(valium.rules.allowedWindows).toEqual([{ start: '06:00', end: '08:00' }, { start: '20:00', end: '22:00' }]);
  expect(valium.rules).not.toHaveProperty('windowTimingOverride');
  expect(valium.rules).not.toHaveProperty('windowTimingPreference');
  await api.get('/api/medications/' + valium.medicationId).expect(200)
    .expect(({ body }) => expect(body.windowTimingPreference).toBe('prefer-start'));
  const { body: proposal }: { body: ScheduleProposal } = await api.post('/api/days/' + day.id + '/schedule-preview')
    .send({ ...key(), expectedVersion: day.version }).expect(201);
  expect(proposal.result.assignments).toHaveLength(11);
  const naltrexone = day.medications.find(({ rules }) => rules.name === 'Naltrexone')!;
  expect(proposal.result.assignments.filter((dose) => dose.medicationId === naltrexone.medicationId)
    .map((dose) => dose.localTime)).toEqual(['21:00']);
  const valiumTimes = proposal.result.assignments.filter(({ medicationId }) => medicationId === valium.medicationId)
    .map(({ localTime }) => localTime).sort();
  expect(valiumTimes).toEqual(['06:00', '20:00']);

  await api.put(patientPath).send({ ...key(), expectedVersion: patient.version, name: 'Edited John', medicationWindow: null }).expect(200);
  await api.post('/api/debug/seed-patient').expect(204);
  await api.get(patientPath).expect(200).expect(({ body }) => expect(body.name).toBe('Edited John'));
  await api.get(dayPath).expect(200).expect(({ body }) => expect(body.version).toBe(day.version));
});

it('adds active catalog meetings to a previously seeded patient without overwriting edits or refreshing days', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  await api.put('/api/clinic-settings').send(settings).expect(200);
  await api.post('/api/debug/seed-meetings').expect(204);
  const { body: meetings } = await api.get('/api/meetings').expect(200);
  const edited = meetings.find(({ name }: { name: string }) => name === 'Morning Group 1')!;
  const archived = meetings.find(({ name }: { name: string }) => name === 'Morning Group 2')!;
  await api.delete('/api/meetings/' + archived.id).expect(204);
  await api.post('/api/debug/seed-patient').expect(204);
  const { body: [patient] }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const initialDefaults = (await api.get('/api/patients/' + patient!.id + '/meetings/' + localDate).expect(200)).body;
  await api.put('/api/patients/' + patient!.id + '/meetings/' + localDate).send({
    ...key(), expectedVersion: initialDefaults.version, meetingId: edited.id,
    value: { name: edited.name, startTime: '09:15', durationMinutes: 45 },
  }).expect(200);
  await api.post('/api/meetings').send({ name: 'New active group', startTime: '12:00', durationMinutes: 30 }).expect(201);

  await api.post('/api/debug/seed-patient').expect(204);
  const patientPath = '/api/patients/' + patient!.id;
  const defaults = (await api.get(patientPath + '/meetings/' + localDate).expect(200)).body.meetings;
  expect(defaults.map(({ rules }: { rules: AssignedMeeting['rules'] }) => rules.name).sort()).toEqual([
    'Afternoon Group 1', 'Afternoon Group 2', 'Evening Group', 'Morning Group 1', 'New active group',
  ]);
  expect(defaults.find(({ rules }: { rules: AssignedMeeting['rules'] }) => rules.name === 'Morning Group 1')!.rules)
    .toMatchObject({ startTime: '09:15', durationMinutes: 45 });
  const dayPath = patientPath + '/days/' + localDate;
  const before = (await api.get(dayPath).expect(200)).body;
  expect(before).toMatchObject({ needsRefresh: true });
  const refreshed = await api.put(dayPath).send({ ...key(), expectedVersion: before.version, kind: 'refresh', baselineToken: before.refreshReview.token })
    .expect(200);
  expect(refreshed.body.meetings).toHaveLength(5);
  expect(refreshed.body.meetings.map(({ rules }: { rules: AssignedMeeting['rules'] }) => rules.name)).not.toContain('Morning Group 2');
});

it('explains when a legacy timezone change puts today before the seeded regimen', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  await api.put('/api/clinic-settings').send({ ...settings, timezone: 'UTC' }).expect(200);
  await api.post('/api/debug/seed-patient').expect(204);
  await api.put('/api/clinic-settings').send(settings).expect(409);
  await app!.get(DataSource).manager.update(ClinicSettingsEntity, { id: 1 }, { timezone: settings.timezone });
  await api.post('/api/debug/seed-patient').expect(409).expect(({ body }) => {
    expect(body.message).toContain('2026-11-27');
  });
});

it('resets application data and sessions and restores access through seeded staff', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  await api.put('/api/clinic-settings').send(settings).expect(200);
  await api.post('/api/debug/seed-patient').expect(204);
  await api.post('/api/meetings').send({ name: 'Fictional meeting', startTime: '09:00', durationMinutes: 20 }).expect(201);
  const { body: [patient] }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const { body: day }: { body: DayPlan } = await api.get('/api/patients/' + patient!.id + '/days/' + localDate).expect(200);
  await api.post('/api/days/' + day.id + '/schedule-preview').send({ ...key(), expectedVersion: day.version }).expect(201);
  const dose = day.obligations[0]!;
  const { body: recorded } = await api.post('/api/doses/' + dose.id + '/events')
    .send({ ...key(), expectedVersion: day.version, status: 'given', occurredAt: localDate + 'T13:30:00Z' }).expect(201);
  expect(recorded.event.discrepancies.length).toBeGreaterThan(0);
  await api.post('/api/events/' + recorded.event.id + '/corrections')
    .send({ ...key(), expectedVersion: recorded.ownerDayVersion, status: 'missed' }).expect(201);
  const db = app!.get(DataSource);
  const guardQuery = "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name";
  const guards = await db.query(guardQuery);
  const { body: previousStaff }: { body: StaffMember[] } = await api.get('/api/staff').expect(200);
  await api.post('/api/staff').send({ name: 'Temporary account', jobTitle: 'Nurse', ...key() }).expect(201);
  expect(guards).toHaveLength(5);

  await db.query(`CREATE TRIGGER fail_reset BEFORE DELETE ON administration_event
    BEGIN SELECT RAISE(ABORT, 'Test reset failure'); END`);
  app!.useLogger(false);
  await api.delete('/api/debug/database').expect(500);
  await db.query('DROP TRIGGER fail_reset');
  await api.get('/api/clinic-settings').expect(200, settings);
  await api.get('/api/doses/' + dose.id + '/events').expect(200).expect(({ body }) => expect(body.events).toHaveLength(2));
  expect(await db.query(guardQuery)).toEqual(guards);

  await api.delete('/api/debug/database').expect(204);
  expect((await api.get('/api/auth/session').expect(200)).body).toBeNull();
  await api.get('/api/clinic-settings').expect(401);
  for (const { tableName, target } of db.entityMetadatas) {
    expect(await db.query(`SELECT COUNT(*) AS count FROM "${tableName}"`), tableName)
      .toEqual([{ count: target === StaffMemberEntity ? 6 : target === MutationReceiptEntity ? 2 : target === ClinicSettingsEntity ? 1 : 0 }]);
  }
  const signedBackIn = await staffSession(app!);
  const { body: currentStaff }: { body: StaffMember[] } = await signedBackIn.get('/api/staff').expect(200);
  expect(currentStaff.map(({ username }) => username)).toEqual(previousStaff.map(({ username }) => username));
  expect(currentStaff.map(({ id }) => id)).not.toEqual(previousStaff.map(({ id }) => id));
  await signedBackIn.get('/api/clinic-settings').expect(200, {
    timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' },
  });
  await signedBackIn.post('/api/debug/seed-patient').expect(204);
  await signedBackIn.get('/api/patients').expect(200).expect(({ body }) => expect(body).toHaveLength(1));
  await signedBackIn.get('/api/patients/' + patient!.id).expect(404);
  expect(await db.query(guardQuery)).toEqual(guards);
  expect(await db.query('PRAGMA foreign_key_check')).toEqual([]);
});
