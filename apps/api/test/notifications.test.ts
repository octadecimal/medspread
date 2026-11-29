import { randomUUID } from 'node:crypto';
import type { Patient } from '@medspread/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PatientNotifications1795564800010 } from '../src/database/migrations/PatientNotifications';
import { createApp } from '../src/main';
import { firebasePushTransport, type PushTransport } from '../src/notifications/firebase-push';
import { NotificationsService } from '../src/notifications/notifications.service';
import * as candidates from '../src/notifications/notification-candidates';
import { rollBackTo } from './roll-back-to';
import { staffSession } from './staff-session';

const preferences = '/api/me/notifications';
const splitPreferences = preferences + '/preferences';
const defaultSplitPreferences = { scheduledDoses: true, upcomingGroups: true, closing: true };
const device = preferences + '/device';
const debug = '/api/debug/notifications';
let app: Awaited<ReturnType<typeof createApp>>;

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS', '1');
  vi.stubEnv('MEDSPREAD_FCM_ENABLED', undefined);
  vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', undefined);
  app = await createApp(':memory:');
  await app.init();
});

afterEach(async () => {
  await app.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function addPatient(staff: Awaited<ReturnType<typeof staffSession>>, name: string) {
  const { body } = await staff.post('/api/patients').send({ password: 'test', idempotencyKey: randomUUID(), name, medicationWindow: null }).expect(201);
  const patient = body as Patient;
  const api = request.agent(app.getHttpServer());
  await api.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  return { patient, api };
}

it('persists only the signed-in patient’s own notification options', async () => {
  const staff = await staffSession(app);
  const first = await addPatient(staff, 'First patient');
  const second = await addPatient(staff, 'Second patient');
  const defaults = { upcoming: true, closing: true };
  await request(app.getHttpServer()).get(preferences).expect(401);
  await staff.get(preferences).expect(403);
  await first.api.get('/api/runtime-config').expect(200, {
    allowFutureAdministrations: true, debugTools: false, hostedDebug: false,
  });
  await first.api.get(preferences).expect(200, defaults);
  await first.api.put(preferences).send({ upcoming: true, closing: false, patientId: second.patient.id }).expect(400);
  const options = { upcoming: true, closing: false };
  await first.api.put(preferences).send(options).expect(200, options);
  await first.api.post('/api/auth/logout').expect(204);
  await first.api.post('/api/auth/login').send({ username: first.patient.username, password: 'test' }).expect(200);
  await first.api.get(preferences).expect(200, options);
  await second.api.get(preferences).expect(200, defaults);
});

it('backfills both reminder categories for existing opt-ins and opt-outs', async () => {
  const staff = await staffSession(app);
  const optedIn = await addPatient(staff, 'Opted in');
  const optedOut = await addPatient(staff, 'Opted out');
  const unsaved = await addPatient(staff, 'No saved preferences');
  const db = app.get(DataSource);
  await rollBackTo(db, PatientNotifications1795564800010.name);
  await db.query('INSERT INTO notification_preference (patient_id, upcoming, closing) VALUES (?, 1, 0), (?, 0, 1)',
    [optedIn.patient.id, optedOut.patient.id]);
  await db.runMigrations();

  await optedIn.api.get(splitPreferences).expect(200, { scheduledDoses: true, upcomingGroups: true, closing: false });
  await optedOut.api.get(splitPreferences).expect(200, { scheduledDoses: false, upcomingGroups: false, closing: true });
  await unsaved.api.get(splitPreferences).expect(200, defaultSplitPreferences);
});

it('keeps the legacy preference payload compatible and preserves split settings on closing-only edits', async () => {
  const staff = await staffSession(app);
  const { api } = await addPatient(staff, 'Split preferences');
  const options = { scheduledDoses: false, upcomingGroups: true, closing: false };
  await staff.get(splitPreferences).expect(403);
  await api.get(splitPreferences).expect(200, defaultSplitPreferences);
  await api.put(splitPreferences).send({ ...options, upcomingGroups: 'true' }).expect(400);
  await api.put(splitPreferences).send(options).expect(200, options);
  await api.get(preferences).expect(200, { upcoming: true, closing: false });
  await api.put(preferences).send({ upcoming: true, closing: true }).expect(200, { upcoming: true, closing: true });
  await api.get(splitPreferences).expect(200, { ...options, closing: true });
  await api.put(preferences).send({ upcoming: false, closing: true }).expect(200, { upcoming: false, closing: true });
  await api.get(splitPreferences).expect(200, { scheduledDoses: false, upcomingGroups: false, closing: true });
  await api.put(preferences).send({ upcoming: true, closing: true }).expect(200, { upcoming: true, closing: true });
  await api.get(splitPreferences).expect(200, { scheduledDoses: true, upcomingGroups: true, closing: true });
});

it.each([
  { scheduledDoses: false, upcomingGroups: true, closing: false, kinds: ['group'] },
  { scheduledDoses: true, upcomingGroups: false, closing: true, kinds: ['medication', 'ready', 'closing'] },
])('honors split preferences in scheduled delivery and debug sends for $kinds', async ({ kinds, ...options }) => {
  const staff = await staffSession(app);
  const { patient, api } = await addPatient(staff, 'Split delivery');
  await api.put(splitPreferences).send(options).expect(200);
  await api.post(device).send({ token: 'split-reminders-device' }).expect(204);
  const now = Date.now();
  const allKinds = ['medication', 'ready', 'group', 'closing'] as const;
  vi.spyOn(candidates, 'readNotificationCandidates').mockResolvedValue(allKinds.map(kind => ({
    id: kind, kind, title: 'Medspread', body: kind, dueAt: now, expiresAt: now + 60_000,
  })));
  const transport = vi.fn<PushTransport>().mockResolvedValue('accepted');
  await new NotificationsService(app.get(DataSource), transport).dispatch();
  expect(transport.mock.calls.map(([, notification]) => notification.body)).toEqual(kinds);

  for (const kind of allKinds) {
    const { body } = await staff.post(debug + '/send').send({ patientId: patient.id, kind }).expect(200);
    expect(body.message).toMatch(kinds.includes(kind) ? /delivery is disabled/i : /category turned off/i);
  }
});

it('moves a shared device to its latest account and removes only that session’s devices on logout', async () => {
  const staff = await staffSession(app);
  const first = await addPatient(staff, 'First patient');
  const second = await addPatient(staff, 'Second patient');
  const shared = { token: 'shared-device-token' };
  const other = { token: 'other-device-token' };
  const rotated = { token: 'rotated-device-token' };
  const recipients = debug + '/recipients';
  const counts = async () => (await staff.get(recipients).expect(200)).body.map(
    ({ id, deviceCount }: { id: string; deviceCount: number }) => [id, deviceCount],
  );
  await first.api.get(recipients).expect(403);
  await first.api.post(device).send({ token: '' }).expect(400);
  await first.api.post(device).send(shared).expect(204);
  await second.api.post(device).send(shared).expect(204);
  await first.api.post(device).send(other).expect(204);
  await first.api.post(device).send(rotated).expect(204);
  await first.api.delete(device).send(shared).expect(204);
  expect(await counts()).toEqual([[first.patient.id, 1], [second.patient.id, 1]]);
  await first.api.post('/api/auth/logout').expect(204);
  expect(await counts()).toEqual([[first.patient.id, 0], [second.patient.id, 1]]);
  await second.api.post('/api/auth/logout').expect(204);
  expect(await counts()).toEqual([[first.patient.id, 0], [second.patient.id, 0]]);
});

it.each(['patient', 'staff'])('detaches the previous installation on %s sign-in even without the prior cookie', async (role) => {
  const staff = await staffSession(app);
  const previous = await addPatient(staff, 'Previous account');
  const next = await addPatient(staff, 'Next account');
  const token = 'token-from-expired-session';
  const secondDevice = request.agent(app.getHttpServer());
  await secondDevice.post('/api/auth/login').send({ username: previous.patient.username, password: 'test' }).expect(200);
  await previous.api.post(device).send({ token }).expect(204);
  await secondDevice.post(device).send({ token: 'other-phone' }).expect(204);
  const login = { username: role === 'staff' ? 'test.doctor' : next.patient.username, notificationDeviceToken: token };
  const expired = request(app.getHttpServer());
  const count = async () => (await staff.get(debug + '/recipients').expect(200)).body.find(({ id }: Patient) => id === previous.patient.id).deviceCount;
  await expired.post('/api/auth/login').send({ ...login, password: 'wrong' }).expect(401);
  await expired.post('/api/auth/login').send({ ...login, username: 'nonexistent', password: 'test' }).expect(401);
  await expired.post('/api/auth/login').send({ ...login, username: 'admin', password: 'test' }).expect(401);
  expect(await count()).toBe(2);
  const { body } = await expired.post('/api/auth/login').send({ ...login, password: 'test' }).expect(200);
  expect(body).toMatchObject({ username: login.username, role });
  expect(await count()).toBe(1);
});

it('previews representative test messages and reports disabled delivery without changing the patient day', async () => {
  const staff = await staffSession(app);
  const { patient, api } = await addPatient(staff, 'Private patient name');
  const before = (await api.get('/api/me/day').expect(200)).body;
  const input = { patientId: patient.id, kind: 'ready' };
  const preview = (await staff.post(debug + '/preview').send(input).expect(200)).body;
  expect(preview).toEqual({ title: expect.stringMatching(/test/i), body: 'Your medication scheduled for 9:00 AM is ready now.' });
  expect(JSON.stringify(preview)).not.toContain(patient.name);
  await api.put(preferences).send({ upcoming: false, closing: true }).expect(200);
  expect((await staff.post(debug + '/send').send(input).expect(200)).body.message).toMatch(/turned off/i);
  await api.put(preferences).send({ upcoming: true, closing: false }).expect(200);
  expect((await staff.post(debug + '/send').send(input).expect(200)).body.message).toMatch(/no registered devices/i);
  await api.post(device).send({ token: 'disabled-provider-device' }).expect(204);
  const result = (await staff.post(debug + '/send').send(input).expect(200)).body;
  expect(result.message).toMatch(/disabled/i);
  await api.get('/api/me/day').expect(200, before);
  await staff.post('/api/patients/' + patient.id + '/archive').send({ idempotencyKey: randomUUID(), expectedVersion: 1 }).expect(200);
  await staff.get(debug + '/recipients').expect(200, []);
  await staff.post(debug + '/preview').send(input).expect(404);
});

it('honors independent preferences, uses the occurrence deadline, and keeps claims across overlapping scans', async () => {
  const staff = await staffSession(app);
  const { patient, api } = await addPatient(staff, 'Scheduled reminder patient');
  const other = await addPatient(staff, 'Opted-out patient');
  await api.put(preferences).send({ upcoming: true, closing: false }).expect(200);
  await other.api.put(preferences).send({ upcoming: false, closing: false }).expect(200);
  await api.post(device).send({ token: 'schedule-device' }).expect(204);
  await other.api.post(device).send({ token: 'opted-out-device' }).expect(204);
  const now = Date.now();
  const first = { id: 'planned-group', kind: 'group' as const, title: 'Upcoming group', body: 'Group at 10:00', dueAt: now, expiresAt: now + 60_000 };
  const closing = { ...first, id: 'planned-closing', kind: 'closing' as const };
  const read = vi.spyOn(candidates, 'readNotificationCandidates').mockResolvedValue([first, closing]);
  const transport = vi.fn<PushTransport>().mockResolvedValue('accepted');
  const database = app.get(DataSource);
  const firstScan = new NotificationsService(database, transport);
  await Promise.all([firstScan.dispatch(), new NotificationsService(database, transport).dispatch()]);
  await api.post(device).send({ token: 'rotated-schedule-device' }).expect(204);
  await firstScan.dispatch();
  vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
  await firstScan.dispatch();
  expect(read).toHaveBeenCalled();
  expect(transport.mock.calls).toEqual([['schedule-device', { title: first.title, body: first.body }, first.expiresAt]]);
  await api.put(preferences).send({ upcoming: false, closing: true }).expect(200);
  vi.spyOn(Date, 'now').mockReturnValue(now);
  await staff.post('/api/patients/' + patient.id + '/archive').send({ idempotencyKey: randomUUID(), expectedVersion: 1 }).expect(200);
  await firstScan.dispatch();
  expect(transport).toHaveBeenCalledTimes(1);
});

it('dispatches each reminder type on a registered device with default preferences', async () => {
  const staff = await staffSession(app);
  const { patient, api } = await addPatient(staff, 'Default preferences patient');
  await api.post(device).send({ token: 'default-reminder-device' }).expect(204);
  const now = Date.now();
  const kinds = ['medication', 'ready', 'group', 'closing'] as const;
  vi.spyOn(candidates, 'readNotificationCandidates').mockResolvedValue(kinds.map((kind) => ({
    id: kind, kind, title: kind, body: 'Reminder', dueAt: now, expiresAt: now + 60_000,
  })));
  const transport = vi.fn<PushTransport>().mockResolvedValue('accepted');
  const notifications = new NotificationsService(app.get(DataSource), transport);
  await notifications.dispatch();
  expect(transport.mock.calls.map(([token, { title }]) => [token, title])).toEqual(
    kinds.map((kind) => ['default-reminder-device', kind]),
  );
  expect((await notifications.sendTest({ patientId: patient.id, kind: 'closing' })).message).toMatch(/accepted 1 of 1/i);
});

it('enables FCM for explicitly configured ADC unless the delivery switch is off', () => {
  expect(firebasePushTransport()).toBeNull();
  vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', 'test-adc.json');
  expect(firebasePushTransport()).toBeTypeOf('function');
  vi.stubEnv('MEDSPREAD_FCM_ENABLED', '0');
  expect(firebasePushTransport()).toBeNull();
  vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', undefined);
  vi.stubEnv('MEDSPREAD_FCM_ENABLED', '1');
  expect(firebasePushTransport()).toBeTypeOf('function');
});

it('starts separate patients’ deliveries without waiting for the first provider response', async () => {
  const staff = await staffSession(app);
  for (const token of ['first-delivery-device', 'second-delivery-device']) {
    const { api } = await addPatient(staff, token);
    await api.put(preferences).send({ upcoming: true, closing: false }).expect(200);
    await api.post(device).send({ token }).expect(204);
  }
  const now = Date.now();
  vi.spyOn(candidates, 'readNotificationCandidates').mockResolvedValue([{ id: 'upcoming-group', kind: 'group',
    title: 'Medspread', body: 'Your event starts at 10:00.', dueAt: now, expiresAt: now + 60_000 }]);
  const first = Promise.withResolvers<'accepted'>();
  const transport = vi.fn<PushTransport>().mockImplementationOnce(() => first.promise).mockResolvedValue('accepted');
  const pending = new NotificationsService(app.get(DataSource), transport).dispatch();
  try {
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
  } finally {
    first.resolve('accepted');
    await pending;
  }
});

it('keeps the ready claim when its original window closes and the same slot becomes eligible again', async () => {
  const staff = await staffSession(app);
  const { api } = await addPatient(staff, 'Ready reminder patient');
  await api.put(preferences).send({ upcoming: false, closing: true }).expect(200);
  await api.post(device).send({ token: 'ready-device' }).expect(204);
  const dueAt = Date.now();
  const now = vi.spyOn(Date, 'now').mockReturnValue(dueAt);
  const claimUntil = dueAt + 120_000;
  const expiresAt = dueAt + 60_000;
  const notification = {
    title: 'Medspread', body: 'Your medication scheduled for 9:00 AM is ready now.',
    target: { dayId: 'patient-day', date: '2026-11-27', itemId: 'obligation', scheduledAt: '2026-11-27T09:00:00.000Z' },
  };
  const ready: candidates.NotificationCandidate = { id: `ready:obligation:${dueAt}`, kind: 'ready',
    ...notification, dueAt, expiresAt, claimUntil };
  const read = vi.spyOn(candidates, 'readNotificationCandidates').mockResolvedValue([ready]);
  const transport = vi.fn<PushTransport>().mockResolvedValue('accepted');
  const service = new NotificationsService(app.get(DataSource), transport);
  await service.dispatch();
  expect(transport).not.toHaveBeenCalled();
  await api.put(preferences).send({ upcoming: true, closing: false }).expect(200);
  await service.dispatch();
  now.mockReturnValue(expiresAt);
  read.mockResolvedValue([{ ...ready, expiresAt: claimUntil }]);
  await service.dispatch();
  expect(transport.mock.calls).toEqual([['ready-device', notification, expiresAt]]);
});

it('reports partial provider outcomes and removes an unregistered token', async () => {
  const staff = await staffSession(app);
  const { patient, api } = await addPatient(staff, 'Test delivery patient');
  const secondDevice = request.agent(app.getHttpServer());
  await secondDevice.post('/api/auth/login').send({ username: patient.username, password: 'test' }).expect(200);
  await api.post(device).send({ token: 'live-device' }).expect(204);
  await secondDevice.post(device).send({ token: 'invalid-device' }).expect(204);
  const transport = vi.fn<PushTransport>(async (token) => token === 'live-device' ? 'accepted' : 'unregistered');
  const notifications = new NotificationsService(app.get(DataSource), transport);
  const input = { patientId: patient.id, kind: 'closing' as const };
  await api.put(preferences).send({ upcoming: true, closing: false }).expect(200);
  expect((await notifications.sendTest(input)).message).toMatch(/turned off/i);
  expect(transport).not.toHaveBeenCalled();
  await api.put(preferences).send({ upcoming: false, closing: true }).expect(200);
  expect((await notifications.sendTest(input)).message).toMatch(/accepted 1 of 2/i);
  expect((await notifications.sendTest(input)).message).toMatch(/accepted 1 of 1/i);
  expect(transport.mock.calls.map(([token]) => token).toSorted()).toEqual(['invalid-device', 'live-device', 'live-device']);
});

it('delivers request changes once to the assigned staff and the owning patient only', async () => {
  const staff = await staffSession(app);
  const { api } = await addPatient(staff, 'Request owner');
  const other = await addPatient(staff, 'Unrelated patient');
  const { body: directory } = await staff.get('/api/staff').expect(200);
  const assigned = directory.find(({ username }: { username: string }) => username === 'test.doctor');
  await staff.post(device).send({ token: 'assigned-staff', username: 'stale-account' }).expect(409);
  await staff.post(device).send({ token: 'assigned-staff', username: 'test.doctor' }).expect(204);
  await staff.get(debug + '/recipients?role=staff').expect(200)
    .expect(({ body }) => expect(body).toContainEqual(expect.objectContaining({ id: assigned.id, deviceCount: 1 })));
  await api.post(device).send({ token: 'owning-patient' }).expect(204);
  await other.api.post(device).send({ token: 'unrelated-patient' }).expect(204);
  const unrelatedStaff = request.agent(app.getHttpServer());
  await unrelatedStaff.post('/api/auth/login').send({ username: 'test.nurse', password: 'test' }).expect(200);
  await unrelatedStaff.post(device).send({ token: 'unrelated-staff' }).expect(204);
  const transport = vi.fn<PushTransport>().mockResolvedValue('accepted');
  const notifications = new NotificationsService(app.get(DataSource), transport);

  const prefix = 'Could we meet? I have a question. ';
  const fill = 'a'.repeat(158 - prefix.length);
  const preview = prefix + fill + '🙂…';
  const input = {
    recipientId: assigned.id, message: 'Could we meet?\nI have a question. ' + fill + '🙂 Follow-up',
    idempotencyKey: randomUUID(),
  };
  const { body: item } = await api.post('/api/me/requests').send(input).expect(201);
  await api.post('/api/me/requests').send(input).expect(201);
  const visitor = await api.post('/api/me/requests').send({
    visitorName: 'Private visitor', relation: 'Family', over18: true, idempotencyKey: randomUUID(),
  }).expect(201);
  await notifications.dispatch();
  expect(transport.mock.calls.map(([token, text]) => [token, text])).toEqual([
    ['assigned-staff', { title: 'Request owner', body: preview, route: 'staff-requests' }],
  ]);

  await staff.put('/api/staff/requests/' + item.id).send({ status: 'in-progress' }).expect(200);
  await staff.put('/api/staff/requests/' + item.id).send({ status: 'in-progress' }).expect(200);
  await staff.put('/api/staff/requests/' + visitor.body.id).send({ status: 'approved' }).expect(200);
  await notifications.dispatch();
  await notifications.dispatch();
  expect(transport.mock.calls.map(([token, text]) => [token, text])).toEqual([
    ['assigned-staff', { title: 'Request owner', body: preview, route: 'staff-requests' }],
    ['owning-patient', { title: 'Medspread', body: 'You have a request update.', route: 'patient-requests' }],
    ['owning-patient', { title: 'Medspread', body: 'You have a request update.', route: 'patient-requests' }],
  ]);

  await staff.post(debug + '/preview').send({ staffId: assigned.id, kind: 'request-assigned' }).expect(200, {
    title: 'Medspread test · Alex Example', body: 'Could we talk about my schedule?', route: 'staff-requests',
  });

  await staff.post('/api/auth/logout').expect(204);
  const secondStaff = await staffSession(app);
  await api.post('/api/me/requests').send({ ...input, idempotencyKey: randomUUID() }).expect(201);
  await notifications.dispatch();
  expect(transport).toHaveBeenCalledTimes(3);

  await api.post('/api/me/requests').send({ ...input, idempotencyKey: randomUUID() }).expect(201);
  await secondStaff.delete('/api/debug/database').expect(204);
  expect(await app.get(DataSource).query('SELECT request_id FROM request_notification')).toEqual([]);
});
