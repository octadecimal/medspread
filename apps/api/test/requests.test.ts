import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { databaseOptions } from '../src/database/data-source';
import { MealReplacementRequests1795564800012 } from '../src/database/migrations/MealReplacementRequests';
import { createApp } from '../src/main';
import { rollBackTo } from './roll-back-to';

it('upgrades an existing database and keeps staff requests private, durable and ordered through their lifecycle', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  const folder = await mkdtemp(join(tmpdir(), 'medspread-requests-'));
  const database = join(folder, 'requests.sqlite');
  const options = databaseOptions(database);
  const legacy = new DataSource({
    ...options, migrations: Object.values(options.migrations ?? {}).filter((migration) =>
      typeof migration === 'function' && Number(migration.name.slice(-13)) <= 1795564800011),
  });
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  const key = () => ({ idempotencyKey: randomUUID() });
  const login = async (username: string) => {
    const agent = request.agent(app!.getHttpServer());
    await agent.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
    return agent;
  };
  try {
    await legacy.initialize();
    const alexId = randomUUID();
    await legacy.query('INSERT INTO patient (id, name, username, version) VALUES (?, ?, ?, 1)',
      [alexId, 'Alex Rivera', 'alex.rivera']);
    const historical = {
      id: randomUUID(), patientName: 'Alex Rivera', message: 'Historical message',
      recipient: { id: randomUUID(), name: 'Historical Nurse', jobTitle: 'Nurse' },
      status: 'completed', createdAt: '2026-01-01T12:00:00.000Z',
    };
    const oldPayload = { recipientId: historical.recipient.id, message: historical.message, ...key() };
    const oldResponse = { ...historical, status: 'sent' };
    await legacy.query('INSERT INTO staff_member (id, username, name, job_title) VALUES (?, ?, ?, ?)',
      [historical.recipient.id, 'historical.nurse', historical.recipient.name, historical.recipient.jobTitle]);
    await legacy.query('INSERT INTO care_request (id, patient_id, recipient_id, message, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [historical.id, alexId, historical.recipient.id, historical.message, historical.status, historical.createdAt]);
    await legacy.query('INSERT INTO mutation_receipt (key, request, response) VALUES (?, ?, ?)',
      [oldPayload.idempotencyKey, JSON.stringify(['care-request:send:' + alexId, oldPayload]), JSON.stringify(oldResponse)]);
    await legacy.destroy();
    app = await createApp(database);
    await app.init();
    const doctor = await login('test.doctor');
    const add = (name: string, jobTitle: string) => doctor.post('/api/staff').send({ name, jobTitle, ...key() }).expect(201);
    const { body: recipient } = await add('Alex Rivera', 'Care coordinator');
    const { body: other } = await add('Morgan Bell', 'Nurse');
    expect(recipient.username).not.toBe('alex.rivera');
    const { body: secondPatient } = await doctor.post('/api/patients')
      .send({ password: 'test', name: 'Morgan Bell', medicationWindow: null, ...key() }).expect(201);
    expect(secondPatient.username).not.toBe(other.username);

    const alex = await login('alex.rivera');
    const second = await login(secondPatient.username);
    const staff = await login(recipient.username);
    const otherStaff = await login(other.username);
    await staff.get('/api/auth/session').expect(200, {
      username: recipient.username, name: 'Alex Rivera', jobTitle: 'Care coordinator', role: 'staff',
    });
    await staff.get('/api/patients').expect(200);
    await staff.get('/api/me/day').expect(403);
    await staff.post('/api/staff').send({ name: 'New name', jobTitle: 'Nurse', ...key() }).expect(201);
    const { body: directory } = await staff.get('/api/staff').expect(200);
    await alex.post('/api/staff').send({ name: 'New name', jobTitle: 'Nurse', ...key() }).expect(403);
    await alex.get('/api/staff/requests').expect(403);
    await staff.get('/api/me/requests').expect(403);
    const { body: recipients } = await alex.get('/api/me/request-recipients').expect(200);
    expect(recipients).toEqual(directory.map(({ id, name, jobTitle }: { id: string; name: string; jobTitle: string }) =>
      ({ id, name, jobTitle })));
    await alex.get('/api/me/requests').expect(200, [historical]);
    await alex.post('/api/me/requests').send(oldPayload).expect(201, oldResponse);
    await (await login('historical.nurse')).get('/api/staff/requests').expect(200, [historical]);
    const payload = { recipientId: recipient.id, message: 'Could we talk today?', ...key() };
    await alex.post('/api/me/requests').send({ ...payload, patientId: secondPatient.id }).expect(400);
    await alex.post('/api/me/requests').send({ ...payload, message: '  ' }).expect(400);
    await alex.post('/api/me/requests').send({ ...payload, recipientId: randomUUID() }).expect(404);
    const { body: item } = await alex.post('/api/me/requests').send(payload).expect(201);
    expect(item).toMatchObject({
      recipient: { id: recipient.id, name: 'Alex Rivera', jobTitle: 'Care coordinator' },
      patientName: 'Alex Rivera', message: payload.message, status: 'sent',
    });
    await alex.post('/api/me/requests').send(payload).expect(201, item);
    await alex.get('/api/me/requests').expect(200, [item, historical]);
    await second.get('/api/me/requests').expect(200, []);
    await otherStaff.get('/api/staff/requests').expect(200, []);
    await staff.get('/api/staff/requests').expect(200, [item]);
    const status = '/api/staff/requests/' + item.id;
    await otherStaff.put(status).send({ status: 'in-progress' }).expect(404);
    await alex.put(status).send({ status: 'in-progress' }).expect(403);
    await staff.put(status).send({ status: 'completed' }).expect(409);
    await staff.put(status).send({ status: 'in-progress' }).expect(200, { ...item, status: 'in-progress' });
    await staff.put(status).send({ status: 'in-progress' }).expect(200, { ...item, status: 'in-progress' });
    await staff.put(status).send({ status: 'completed' }).expect(200, { ...item, status: 'completed' });
    await staff.put(status).send({ status: 'in-progress' }).expect(409);

    await app.close();
    app = await createApp(database);
    await app.init();
    await (await login(recipient.username)).get('/api/staff').expect(200, directory);
    await (await login('alex.rivera')).get('/api/me/requests').expect(200, [{ ...item, status: 'completed' }, historical]);
    await (await login(recipient.username)).get('/api/staff/requests').expect(200, [{ ...item, status: 'completed' }]);
    expect(await app.get(DataSource).query('PRAGMA foreign_key_check')).toEqual([]);
  } finally {
    if (legacy.isInitialized) await legacy.destroy();
    await app?.close();
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true, force: true });
  }
});

it('shares meal replacements with all staff while keeping patient history private', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  const app = await createApp(':memory:');
  try {
    await app.init();
    const login = async (username: string) => {
      const agent = request.agent(app.getHttpServer());
      await agent.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
      return agent;
    };
    const doctor = await login('test.doctor');
    const { body: member } = await doctor.post('/api/staff').send({
      name: 'Shared Nurse', jobTitle: 'Nurse', idempotencyKey: randomUUID(),
    }).expect(201);
    const nurse = await login(member.username);
    const addPatient = async (name: string) => {
      const { body } = await doctor.post('/api/patients').send({
        password: 'test', name, medicationWindow: null, idempotencyKey: randomUUID(),
      }).expect(201);
      return login(body.username);
    };
    const patient = await addPatient('Meal Example');
    const otherPatient = await addPatient('Other Patient');
    const path = '/api/me/requests';
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-27T04:00:00Z'));
    await patient.get(path + '/meal-defaults').expect(200, { mealDate: '2026-11-27' });
    const meal = { mealDate: '2026-11-27', meal: 'Chicken & Rice', notes: '  Please pack it.  ', idempotencyKey: randomUUID() };
    for (const invalid of [
      { ...meal, meal: 'Pizza' }, { ...meal, mealDate: '2026-11-31' },
      { ...meal, notes: 'a'.repeat(2001) }, { ...meal, recipientId: member.id },
    ]) {
      await patient.post(path).send(invalid).expect(400);
    }
    const { body: item } = await patient.post(path).send(meal).expect(201);
    expect(item).toMatchObject({ patientName: 'Meal Example', meal: meal.meal, mealDate: meal.mealDate, notes: 'Please pack it.', status: 'sent' });
    expect(item).not.toHaveProperty('recipient');
    await patient.post(path).send(meal).expect(201, item);
    await patient.post(path).send({ ...meal, meal: 'Hamburger' }).expect(409);
    await doctor.get('/api/staff/requests/all').expect(200, [item]);
    await nurse.get('/api/staff/requests/all').expect(200, [item]);
    for (const username of ['test.nurse', 'test.tech', 'test.therapist', 'test.kitchen', 'test.case.manager']) {
      await (await login(username)).get('/api/staff/requests/all').expect(200, [item]);
    }
    await nurse.get('/api/staff/requests').expect(200, []);
    await patient.get(path).expect(200, []);
    await otherPatient.get(path + '/all').expect(200, []);
    await otherPatient.put('/api/staff/requests/' + item.id).send({ status: 'in-progress' }).expect(403);
    await nurse.put('/api/staff/requests/' + item.id).send({ status: 'in-progress' }).expect(200);
    await doctor.put('/api/staff/requests/' + item.id).send({ status: 'completed' }).expect(200);
    await patient.get(path + '/all').expect(200, [{ ...item, status: 'completed' }]);
    const { body: withoutNotes } = await patient.post(path).send({
      meal: 'Grilled Cheese', mealDate: '2026-11-28', idempotencyKey: randomUUID(),
    }).expect(201);
    expect(withoutNotes.notes).toBe('');
    const database = app.get(DataSource);
    await rollBackTo(database, MealReplacementRequests1795564800012.name);
    await expect(database.undoLastMigration()).rejects.toThrow('cannot be represented by the previous schema');
    await database.runMigrations();
    await patient.get(path + '/all').expect(200).expect(({ body }) => {
      expect(body).toEqual(expect.arrayContaining([withoutNotes, { ...item, status: 'completed' }]));
    });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await app.close();
  }
});
