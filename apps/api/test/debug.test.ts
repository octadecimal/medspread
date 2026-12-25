import { randomUUID } from 'node:crypto';
import type {
  AdministrationHistory, CareRequest, DayPlan, GroupSession, Medication, Patient, ScheduleProposal, ScheduledEvent, StaffMember,
} from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/main';
import { staffSession } from './staff-session';
import { MutationReceiptEntity } from '../src/database/versioned-write';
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
  await api.post('/api/debug/seed-clinic').expect(404);
  await api.post('/api/debug/seed-medications').expect(404);
  await api.post('/api/debug/seed-meetings').expect(404);
  await api.post('/api/debug/seed-staff').expect(404);
  await api.delete('/api/debug/database').expect(404);
});

it('seeds a realistic clinic dataset covering all entities and preserves changes across retries', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  const path = '/api/debug/seed-clinic';
  const server = app!.getHttpServer();
  await request(server).post(path).expect(401);

  await Promise.all([api.post(path).expect(204), api.post(path).expect(204)]);

  const { body: staff }: { body: StaffMember[] } = await api.get('/api/staff').expect(200);
  expect(staff).toHaveLength(19);
  expect(staff).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Demo Staff', username: 'demo', jobTitle: 'Doctor' }),
    expect.objectContaining({ name: 'Dr. Elena Morales', jobTitle: 'Doctor' }),
    expect.objectContaining({ name: 'Hannah Cho', jobTitle: 'Nurse' }),
    expect.objectContaining({ name: 'Claire Bennett', jobTitle: 'Therapist' }),
    expect.objectContaining({ name: 'Nadia Al-Mansoor', jobTitle: 'Case Manager' }),
    expect.objectContaining({ name: 'Rosa Delgado', jobTitle: 'Kitchen' }),
  ]));

  const { body: medications }: { body: Medication[] } = await api.get('/api/medications').expect(200);
  expect(medications).toHaveLength(13);
  const levo = medications.find(({ name }) => name === 'Levothyroxine')!;
  const gaba = medications.find(({ name }) => name === 'Gabapentin')!;
  const mag = medications.find(({ name }) => name === 'Magnesium Oxide')!;
  expect(mag.separations).toEqual([
    { medicationId: levo.id, minimumMinutes: 120 },
    { medicationId: gaba.id, minimumMinutes: 120 },
  ]);

  const { body: templates } = await api.get('/api/meetings').expect(200);
  expect(templates).toHaveLength(10);

  const { body: scheduledEvents }: { body: ScheduledEvent[] } = await api.get('/api/events').expect(200);
  expect(scheduledEvents).toHaveLength(5);
  const townHall = scheduledEvents.find(({ revisions }) => revisions[0]?.definition?.name === 'All-House Community Town Hall')!;
  expect(townHall.exceptions).toHaveLength(1);

  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  expect(patients).toHaveLength(14);
  expect(patients.filter(({ archivedAt }) => archivedAt === null)).toHaveLength(13);
  expect(patients.filter(({ archivedAt }) => archivedAt !== null)).toMatchObject([{ name: 'Avery Kim' }]);

  const byName = (name: string) => patients.find((patient) => patient.name === name)!;
  const demoPatient = byName('Demo Patient');
  const elena = byName('Elena Alvarez');
  const marcus = byName('Marcus Chen');
  const hannah = byName('Hannah Brooks');
  const devon = byName('Devon Ramirez');
  const maya = byName('Maya Patel');
  const noah = byName('Noah Lindqvist');
  const caleb = byName('Caleb Washington');
  const grace = byName('Grace Osei');

  // Demo Staff (demo / demo) and Demo Patient (demo.patient / demo) sign in with dedicated passwords and rich seeded data.
  const demoStaffSession = request.agent(server);
  await demoStaffSession.post('/api/auth/login').send({ username: 'demo', password: 'wrong' }).expect(401);
  await demoStaffSession.post('/api/auth/login').send({ username: 'demo', password: 'demo' }).expect(200)
    .expect(({ body }) => expect(body).toMatchObject({ username: 'demo', name: 'Demo Staff', role: 'staff', jobTitle: 'Doctor' }));
  await demoStaffSession.get('/api/staff/requests').expect(200).expect(({ body }) => {
    expect(body.length).toBeGreaterThanOrEqual(3);
  });

  const demoPatientSession = request.agent(server);
  await demoPatientSession.post('/api/auth/login').send({ username: 'demo.patient', password: 'wrong' }).expect(401);
  await demoPatientSession.post('/api/auth/login').send({ username: 'demo.patient', password: 'demo' }).expect(200)
    .expect(({ body }) => expect(body).toMatchObject({ username: 'demo.patient', name: 'Demo Patient', role: 'patient' }));
  await demoPatientSession.post(path).expect(403);
  await demoPatientSession.get('/api/me/day').expect(200).expect(({ body }) => {
    expect(body.scheduleStatus).toBe('approved');
    expect(body.items.some(({ kind, name }: { kind: string; name: string }) => kind === 'meeting' && name === 'Check-In with Care Coordinator')).toBe(true);
    expect(body.items.filter(({ kind }: { kind: string }) => kind === 'medication')).toHaveLength(7);
  });
  await demoPatientSession.get('/api/me/requests/all').expect(200).expect(({ body }) => {
    expect(body.some((req: CareRequest) => 'message' in req)).toBe(true);
    expect(body.some((req: CareRequest) => 'meal' in req && req.meal === 'Chicken & Rice')).toBe(true);
    expect(body.some((req: CareRequest) => 'visitorName' in req && req.visitorName === 'Sam Taylor' && req.status === 'approved')).toBe(true);
    expect(body.some((req: CareRequest) => 'visitorName' in req && req.visitorName === 'Riley Taylor' && req.status === 'sent')).toBe(true);
  });
  expect(demoPatient.username).toBe('demo.patient');

  // Seeded patient accounts can sign in and cannot invoke debug endpoints.
  const patientSession = request.agent(server);
  await patientSession.post('/api/auth/login').send({ username: elena.username, password: 'test' }).expect(200);
  await patientSession.post(path).expect(403);

  // Elena Alvarez: corrected morning Diazepam (missed -> refused)
  const { body: elenaDay }: { body: DayPlan } = await api.get(`/api/patients/${elena.id}/days/${localDate}`).expect(200);
  expect(elenaDay.scheduleStatus).toBe('approved');
  const corrected = elenaDay.obligations.find(({ status }) => status === 'refused')!;
  await api.get(`/api/doses/${corrected.id}/events`).expect(200).expect(({ body }) => {
    expect(body.events.map(({ kind, status }: { kind: string; status: string }) => [kind, status]))
      .toEqual([['recorded', 'missed'], ['correction', 'refused']]);
  });

  // Marcus Chen: overnight handoff from yesterday into today
  const yesterday = '2026-11-25';
  const todayStart = localDate + 'T08:00:00.000Z';
  const { body: marcusPrev }: { body: DayPlan } = await api.get(`/api/patients/${marcus.id}/days/${yesterday}`).expect(200);
  const overnightDose = marcusPrev.obligations.find(({ medication }) => medication.rules.name === 'Trazodone')!;
  expect(overnightDose.currentPlannedAt).toBe(localDate + 'T05:30:00.000Z');
  const overnightHistory = (await api.get(`/api/doses/${overnightDose.id}/events`).expect(200)).body;
  expect(overnightHistory.events).toEqual([
    expect.objectContaining({ kind: 'recorded', status: 'delayed', recordedAt: expect.stringMatching(/^2026-11-26T05:45:/) }),
    expect.objectContaining({ kind: 'recorded', status: 'given', occurredAt: localDate + 'T08:15:00.000Z', receivingDate: localDate }),
    expect.objectContaining({ kind: 'correction', status: 'given', occurredAt: localDate + 'T08:10:00.000Z', recordedAt: new Date(testTime).toISOString() }),
  ]);
  await api.get(`/api/patients/${marcus.id}/days/${localDate}`).expect(200).expect(({ body }) => {
    expect(body.receivedAdministrations).toEqual([expect.objectContaining({ obligationId: overnightDose.id, ownerDayId: marcusPrev.id })]);
  });
  await api.get('/api/staff/handoff/corrections').query({ since: todayStart }).expect(200).expect(({ body }) => {
    expect(body).toEqual(expect.arrayContaining([
      expect.objectContaining({ patientId: marcus.id, dayDate: yesterday, obligationId: overnightDose.id }),
      expect.objectContaining({ patientId: elena.id, dayDate: localDate, obligationId: corrected.id }),
    ]));
  });

  // Hannah Brooks: schedule conflict (needs-review & infeasible preview)
  const { body: hannahDay }: { body: DayPlan } = await api.get(`/api/patients/${hannah.id}/days/${localDate}`).expect(200);
  expect(hannahDay.scheduleStatus).toBe('needs-review');
  await api.post(`/api/days/${hannahDay.id}/schedule-preview`)
    .send({ ...key(), expectedVersion: hannahDay.version }).expect(201)
    .expect(({ body }) => expect(body.result.status).toBe('infeasible'));

  // Devon Ramirez: late wake candidate (11:30 AM resume fits all doses)
  const { body: devonDay }: { body: DayPlan } = await api.get(`/api/patients/${devon.id}/days/${localDate}`).expect(200);
  const wakeAt = localDate + 'T19:30:00.000Z';
  expect(devonDay).toMatchObject({ scheduleStatus: 'approved', scheduleFrom: null });
  expect(devonDay.obligations.some(({ currentPlannedAt }) => currentPlannedAt && currentPlannedAt < wakeAt)).toBe(true);
  await api.post(`/api/days/${devonDay.id}/schedule-preview`).send({ ...key(), expectedVersion: devonDay.version, scheduleFrom: wakeAt })
    .expect(201).expect(({ body }) => {
      expect(body.result.assignments).toHaveLength(devonDay.obligations.length);
      expect(body.result.assignments.every(({ scheduledAt }: { scheduledAt: string }) => scheduledAt >= wakeAt)).toBe(true);
    });

  // Maya Patel: custom 1:1 therapy event + pairwise medication separations scheduled cleanly
  const { body: mayaDay }: { body: DayPlan } = await api.get(`/api/patients/${maya.id}/days/${localDate}`).expect(200);
  expect(mayaDay.meetings.some(({ rules }) => rules.name === 'Individual Therapy — Claire Bennett')).toBe(true);
  expect(mayaDay.obligations.every(({ currentPlannedAt }) => Boolean(currentPlannedAt))).toBe(true);

  // Noah Lindqvist: pinned dose + tomorrow plan
  const { body: noahDay }: { body: DayPlan } = await api.get(`/api/patients/${noah.id}/days/${localDate}`).expect(200);
  expect(noahDay.obligations.some(({ pinnedAt }) => pinnedAt !== null)).toBe(true);
  await api.get(`/api/patients/${noah.id}/days/2026-11-27`).expect(200).expect(({ body }) => {
    expect(body.scheduleStatus).toBe('approved');
    expect(body.meetings.some(({ rules }: { rules: { name: string } }) => rules.name === 'Discharge Planning Conference')).toBe(true);
  });

  // Caleb Washington: draft intake whose doses can't fit until staff lower one count
  const { body: calebDay }: { body: DayPlan } = await api.get(`/api/patients/${caleb.id}/days/${localDate}`).expect(200);
  expect(calebDay.scheduleStatus).toBe('draft');
  const { body: calebProposal }: { body: ScheduleProposal } = await api.post(`/api/days/${calebDay.id}/schedule-preview`)
    .send({ ...key(), expectedVersion: calebDay.version }).expect(201);
  expect(calebProposal.result.status).toBe('infeasible');
  const hydroxyzine = calebDay.medications.find(({ rules }) => rules?.name === 'Hydroxyzine')!;
  await api.put(`/api/patients/${caleb.id}/days/${localDate}`).send({
    ...key(), expectedVersion: calebDay.version, kind: 'medication', medicationId: hydroxyzine.medicationId,
    value: { ...hydroxyzine.rules!, requiredCount: 3 },
  }).expect(200);
  const { body: loweredDay }: { body: DayPlan } = await api.get(`/api/patients/${caleb.id}/days/${localDate}`).expect(200);
  const { body: fitted }: { body: ScheduleProposal } = await api.post(`/api/days/${calebDay.id}/schedule-preview`)
    .send({ ...key(), expectedVersion: loweredDay.version }).expect(201);
  expect(['optimal', 'feasible']).toContain(fitted.result.status);
  expect(fitted.result.assignments).toHaveLength(5);

  // Grace Osei: pending baseline refresh for newly added Trazodone
  const { body: graceDay }: { body: DayPlan } = await api.get(`/api/patients/${grace.id}/days/${localDate}`).expect(200);
  expect(graceDay.needsRefresh).toBe(true);

  // Group attendance seeded for today & yesterday
  const { body: todayGroups }: { body: GroupSession[] } = await api.get('/api/staff/groups').query({ date: localDate }).expect(200);
  const breakfast = todayGroups.find(({ name }) => name === 'Breakfast')!;
  expect(breakfast.participants.some(({ attendance }) => attendance?.status === 'attended')).toBe(true);
  expect(breakfast.participants.some(({ attendance }) => attendance?.status === 'missed')).toBe(true);
  expect(breakfast.participants.some(({ attendance }) => attendance?.status === 'declined')).toBe(true);

  // Requests: staff messages, meal replacements, and batched visitations across statuses
  const { body: requests }: { body: CareRequest[] } = await api.get('/api/staff/requests/all').expect(200);
  expect(requests.some((req) => 'meal' in req && req.meal === 'Grilled Cheese' && req.status === 'sent')).toBe(true);
  expect(requests.some((req) => 'meal' in req && req.meal === 'Chicken & Rice' && req.status === 'in-progress')).toBe(true);
  expect(requests.some((req) => 'meal' in req && req.meal === 'Hamburger' && req.status === 'completed')).toBe(true);
  expect(requests.some((req) => 'visitorName' in req && req.visitorName === 'Rachel Brooks' && req.status === 'sent')).toBe(true);
  expect(requests.some((req) => 'visitorName' in req && req.visitorName === 'Ingrid Lindqvist' && req.status === 'approved')).toBe(true);
  expect(requests.some((req) => 'visitorName' in req && req.visitorName === 'Lukas Lindqvist' && req.status === 'rejected')).toBe(true);
  const openMeal = requests.find((req) => 'meal' in req && req.meal === 'Grilled Cheese')!;

  // Repeat seed preserves edits and does not duplicate data
  const elenaPath = `/api/patients/${elena.id}`;
  await api.put(elenaPath).send({
    ...key(), expectedVersion: elena.version, name: 'Edited Elena', medicationWindow: elena.medicationWindow,
  }).expect(200);
  await api.put(`/api/staff/requests/${openMeal.id}`).send({ status: 'in-progress' }).expect(200);
  await api.post(path).expect(204);
  await api.get(elenaPath).expect(200).expect(({ body }) => expect(body.name).toBe('Edited Elena'));
  await api.get('/api/patients').expect(200).expect(({ body }) => expect(body).toHaveLength(14));
  await api.get(`/api/patients/${elena.id}/days/${localDate}`).expect(200).expect(({ body }) => expect(body.version).toBe(elenaDay.version));
  await api.get(`/api/doses/${overnightDose.id}/events`).expect(200, overnightHistory);
  expect(await app!.get(DataSource).query('PRAGMA foreign_key_check')).toEqual([]);
}, 20_000);

it.each([
  ['12:30 AM', '2026-11-26T08:30:00Z', []],
  ['1:30 PM on the spring-forward day', '2026-03-08T20:30:00Z', ['delayed', 'missed', 'refused']],
  ['1:30 PM on the fall-back day', '2026-11-01T21:30:00Z', ['delayed', 'missed', 'refused']],
  ['8 AM', '2026-11-26T16:00:00Z', ['missed', 'refused']],
  ['2 PM', '2026-11-26T22:00:00Z', ['delayed', 'missed', 'refused']],
  ['9:30 PM', '2026-11-27T05:30:00Z', ['delayed', 'missed', 'refused']],
] as const)('records only what is already due when seeded at %s clinic time', async (label, timestamp, exceptions) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(timestamp));
  const api = await open(true);
  await api.post('/api/debug/seed-clinic').expect(204);
  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const now = Date.parse(timestamp);
  const today = Temporal.Instant.from(timestamp).toZonedDateTimeISO(settings.timezone).toPlainDate();
  const dates = [-1, 0, 1].map((days) => today.add({ days }).toString());
  const unrecorded = new Set<string>();
  const todayExceptions: string[] = [];

  for (const patient of patients) {
    for (const date of dates) {
      const response = await api.get(`/api/patients/${patient.id}/days/${date}`);
      if (response.status === 404) continue;
      const day: DayPlan = response.body;
      for (const { id, status, currentPlannedAt } of day.obligations) {
        const due = currentPlannedAt !== null && Date.parse(currentPlannedAt) <= now;
        if (due && status === 'pending') unrecorded.add(patient.name);
        if (!due) expect(status, `${patient.name} ${date} ${currentPlannedAt}`).toBe('pending');
        if (date === today.toString() && status !== 'pending' && status !== 'given') todayExceptions.push(status);
        const { body: history }: { body: AdministrationHistory } = await api.get(`/api/doses/${id}/events`).expect(200);
        for (const { occurredAt } of history.events) {
          if (occurredAt) expect(Date.parse(occurredAt)).toBeLessThanOrEqual(now);
        }
      }
      if (patient.name === 'Caleb Washington') {
        expect(day.obligations.every(({ currentPlannedAt }) => currentPlannedAt === null)).toBe(true);
      }
    }
  }
  expect([...unrecorded].filter((name) => name !== 'Devon Ramirez' && name !== 'Hannah Brooks')).toEqual([]);
  // At 8 AM the scheduler can place Sofia Kowalski's morning Metformin, the delayed dose, on either side of now.
  const recorded = label === '8 AM' ? todayExceptions.filter((status) => status !== 'delayed') : todayExceptions;
  expect(recorded.toSorted()).toEqual(exceptions);

  for (const date of dates) {
    const { body: groups }: { body: GroupSession[] } = await api.get('/api/staff/groups').query({ date }).expect(200);
    for (const { participants, startTime } of groups) {
      const start = Temporal.PlainDateTime.from(`${date}T${startTime}`).toZonedDateTime(settings.timezone);
      if (start.epochMilliseconds <= now) continue;
      expect(participants.filter(({ attendance }) => attendance)).toEqual([]);
    }
  }
});

it.each([
  ['DST morning (hosted-style no future times)', '2026-03-08T08:02:00Z', '2026-03-07', '2026-03-08T08:00:00Z'],
  ['Wednesday with Town Hall', '2026-11-25T16:00:00Z', '2026-11-24', '2026-11-25T08:00:00Z'],
  ['Saturday weekend programming', '2026-11-28T16:00:00Z', '2026-11-27', '2026-11-28T08:00:00Z'],
] as const)('seeds cleanly on %s', async (_label, timestamp, expectedYesterday, since) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(timestamp));
  const api = await open(true);
  await api.post('/api/debug/seed-clinic').expect(204);
  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const marcus = patients.find(({ name }) => name === 'Marcus Chen')!;
  await api.get('/api/staff/handoff/corrections').query({ since }).expect(200).expect(({ body }) => {
    expect(body).toEqual(expect.arrayContaining([
      expect.objectContaining({ patientId: marcus.id, dayDate: expectedYesterday }),
    ]));
  });
});

it('keeps the six startup staff and seeds the twelve clinic staff idempotently via debug endpoint', async () => {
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

  await Promise.all([api.post(path).expect(204), otherStaffSession.post(path).expect(204)]);
  const { body: records }: { body: StaffMember[] } = await api.get('/api/staff').expect(200);
  expect(records).toHaveLength(20);
  expect(records).toContainEqual(staff);
  expect(records).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Test Doctor', jobTitle: 'Doctor', username: 'test.doctor' }),
    expect.objectContaining({ name: 'Demo Staff', jobTitle: 'Doctor', username: 'demo' }),
    expect.objectContaining({ name: 'Dr. Elena Morales', jobTitle: 'Doctor', username: 'dr.elena.morales' }),
    expect.objectContaining({ name: 'Hannah Cho', jobTitle: 'Nurse', username: 'hannah.cho' }),
    expect.objectContaining({ name: 'Rosa Delgado', jobTitle: 'Kitchen', username: 'rosa.delgado' }),
  ]));
  await api.post(path).expect(204);
  await api.get('/api/staff').expect(200, records);
  await api.get('/api/patients').expect(200, [patient]);
});

it('seeds missing medications with separation rules while preserving edited and archived entries across repeats', async () => {
  const api = await open(true);
  const { body: existing }: { body: Medication } = await api.post('/api/medications').send({
    name: ' hydroXYZine ', strengthForm: 'Edited', requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  }).expect(201);
  await api.post('/api/debug/seed-medications').expect(204);
  const { body: records }: { body: Medication[] } = await api.get('/api/medications').expect(200);
  const diazepam = records.find(({ name }) => name === 'Diazepam')!;
  const mag = records.find(({ name }) => name === 'Magnesium Oxide')!;
  expect(records).toHaveLength(13);
  expect(records).toContainEqual(existing);
  expect(mag.separations).toHaveLength(2);
  expect(diazepam).toMatchObject({
    requiredCount: 0,
    windowTimingPreference: 'prefer-start',
    allowedWindows: [
      { start: '06:00', end: '08:00' }, { start: '11:00', end: '13:00' },
      { start: '16:00', end: '18:00' }, { start: '20:00', end: '22:00' },
    ],
  });
  const { id: diazepamId, archivedAt, ...diazepamRules } = diazepam;
  await api.put('/api/medications/' + diazepamId).send({ ...diazepamRules, windowTimingPreference: 'any' }).expect(200);
  await api.post('/api/debug/seed-medications').expect(204);
  await api.get('/api/medications/' + diazepamId).expect(200, { ...diazepamRules, id: diazepamId, archivedAt, windowTimingPreference: 'any' });
  await api.delete('/api/medications/' + diazepam.id).expect(204);
  const archived = (await api.get('/api/medications').expect(200)).body;
  await api.post('/api/debug/seed-medications').expect(204);
  await api.get('/api/medications').expect(200, archived);
});

it('seeds ten event templates once and preserves edited and archived entries', async () => {
  const api = await open(true);
  await Promise.all([api.post('/api/debug/seed-meetings').expect(204), api.post('/api/debug/seed-meetings').expect(204)]);
  const { body: records } = await api.get('/api/meetings').expect(200);
  expect(records).toHaveLength(10);
  expect(records).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Breakfast', startTime: '07:00', durationMinutes: 30, archivedAt: null }),
    expect.objectContaining({ name: 'Morning Check-In & Goals', startTime: '09:00', durationMinutes: 60, weekdays: [1, 2, 3, 4, 5] }),
    expect.objectContaining({ name: 'Weekend Community Meeting', startTime: '10:00', durationMinutes: 60, weekdays: [6, 7] }),
  ]));
  const first = records.find(({ name }: { name: string }) => name === 'Relapse Prevention Group')!;
  const second = records.find(({ name }: { name: string }) => name === 'Mindfulness & Recovery')!;
  await api.put('/api/meetings/' + first.id).send({ name: 'relapse PREVENTION group', startTime: '13:15', durationMinutes: 45 }).expect(200);
  await api.delete('/api/meetings/' + second.id).expect(204);
  const existing = (await api.get('/api/meetings').expect(200)).body;
  await api.post('/api/debug/seed-meetings').expect(204);
  await api.get('/api/meetings').expect(200, existing);
});

it('resets application data and sessions and restores access through seeded staff', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(testTime));
  const api = await open(true);
  await api.put('/api/clinic-settings').send(settings).expect(200);
  await api.post('/api/debug/seed-clinic').expect(204);
  const { body: patients }: { body: Patient[] } = await api.get('/api/patients').expect(200);
  const caleb = patients.find(({ name }) => name === 'Caleb Washington')!;
  const { body: day }: { body: DayPlan } = await api.get('/api/patients/' + caleb.id + '/days/' + localDate).expect(200);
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
  expect(currentStaff).toHaveLength(6);
  expect(currentStaff.map(({ id }) => id)).not.toEqual(previousStaff.slice(0, 6).map(({ id }) => id));
  await signedBackIn.get('/api/clinic-settings').expect(200, {
    timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' },
  });
  await signedBackIn.post('/api/debug/seed-clinic').expect(204);
  await signedBackIn.get('/api/patients').expect(200).expect(({ body }) => expect(body).toHaveLength(14));
  await signedBackIn.get('/api/patients/' + caleb.id).expect(404);
  expect(await db.query(guardQuery)).toEqual(guards);
  expect(await db.query('PRAGMA foreign_key_check')).toEqual([]);
});
