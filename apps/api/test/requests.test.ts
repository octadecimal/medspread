import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { databaseOptions } from '../src/database/data-source';
import { MealReplacementRequests1795564800012 } from '../src/database/migrations/MealReplacementRequests';
import { VisitationBatches1795564800020 } from '../src/database/migrations/VisitationBatches';
import { VisitorRejections1795564800021 } from '../src/database/migrations/VisitorRejections';
import { VisitorRequests1795564800019 } from '../src/database/migrations/VisitorRequests';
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

it('shares visitor requests with staff and approves only the selected visitor', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  const app = await createApp(':memory:');
  const login = async (username: string) => {
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
    return agent;
  };
  const key = () => ({ idempotencyKey: randomUUID() });
  const path = '/api/me/requests';
  try {
    await app.init();
    const doctor = await login('test.doctor');
    const nurse = await login('test.nurse');
    const addPatient = async (name: string) => {
      const { body } = await doctor.post('/api/patients')
        .send({ name, password: 'test', medicationWindow: null, ...key() }).expect(201);
      return { agent: await login(body.username), id: body.id };
    };
    const { agent: patient, id: patientId } = await addPatient('Visitor Example');
    const { agent: otherPatient } = await addPatient('Other Visitor Example');
    const visitor = { visitorName: '  Robin Rivera  ', relation: '  Friend  ', over18: false, ...key() };
    for (const invalid of [
      { ...visitor, visitorName: '  ' }, { ...visitor, relation: 'x'.repeat(121) },
      { ...visitor, over18: 'false' }, { ...visitor, over18: undefined }, { ...visitor, patientId },
      { ...visitor, meal: 'Hamburger', mealDate: '2026-11-27' },
    ]) {
      await patient.post(path).send(invalid).expect(400);
    }
    const { body: first } = await patient.post(path).send(visitor).expect(201);
    expect(first).toMatchObject({
      patientName: 'Visitor Example', visitorName: 'Robin Rivera', relation: 'Friend', over18: false, status: 'sent',
    });
    await patient.post(path).send(visitor).expect(201, first);
    const firstRow = { ...first, parentId: first.id, position: 0 };
    const { body: second } = await patient.post(path)
      .send({ visitorName: 'Jamie Rivera', relation: 'Sibling', over18: true, ...key() }).expect(201);
    const secondRow = { ...second, parentId: second.id, position: 0 };
    const { body: meal } = await patient.post(path)
      .send({ meal: 'Hamburger', mealDate: '2026-11-27', ...key() }).expect(201);
    await patient.get(path).expect(200, []);
    await otherPatient.get(path + '/all').expect(200, []);
    await nurse.get('/api/staff/requests').expect(200, []);
    await doctor.get('/api/staff/requests/all').expect(200).expect(({ body }) => {
      expect(body).toHaveLength(3);
      expect(body).toEqual(expect.arrayContaining([firstRow, secondRow, meal]));
    });
    const approval = '/api/staff/requests/' + first.id;
    await patient.put(approval).send({ status: 'approved' }).expect(403);
    await nurse.put(approval).send({ status: 'in-progress' }).expect(409);
    await nurse.put('/api/staff/requests/' + meal.id).send({ status: 'approved' }).expect(409);
    await nurse.put('/api/staff/requests/' + meal.id).send({ status: 'rejected' }).expect(409);
    const approved = { ...firstRow, status: 'approved' };
    await nurse.put(approval).send({ status: 'approved' }).expect(200, approved);
    await doctor.put(approval).send({ status: 'approved' }).expect(200, approved);
    await patient.get(path + '/all').expect(200).expect(({ body }) => {
      expect(body).toHaveLength(3);
      expect(body).toEqual(expect.arrayContaining([approved, secondRow, meal]));
    });
    await nurse.get('/api/patients/' + patientId + '/activity').expect(200).expect(({ body }) => {
      expect(body.entries).toEqual(expect.arrayContaining([
        expect.objectContaining({
          kind: 'visitor-request', id: first.id, visitors: [expect.objectContaining({
            id: first.id, visitorName: first.visitorName, relation: first.relation, over18: false, status: 'approved',
          })],
        }),
      ]));
    });
    const database = app.get(DataSource);
    await rollBackTo(database, VisitorRequests1795564800019.name);
    await expect(database.undoLastMigration()).rejects.toThrow('Visitor requests cannot be represented');
    await database.runMigrations();
    await patient.post(path).send(visitor).expect(201, first);
    await patient.get(path + '/all').expect(200).expect(({ body }) => {
      expect(body).toHaveLength(3);
      expect(body).toEqual(expect.arrayContaining([approved, secondRow, meal]));
    });
    expect(await database.query('PRAGMA foreign_key_check')).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});

it('submits a batch atomically and keeps approval on each visitor', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  const app = await createApp(':memory:');
  const login = async (username: string) => {
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
    return agent;
  };
  const path = '/api/me/requests';
  try {
    await app.init();
    const staff = await login('test.nurse');
    const { body: person } = await staff.post('/api/patients').send({
      name: 'Batch Example', password: 'test', medicationWindow: null, idempotencyKey: randomUUID(),
    }).expect(201);
    const patient = await login(person.username);
    const visitors = [
      { visitorName: '  Robin Rivera  ', relation: '  Friend  ', over18: false },
      { visitorName: 'Jamie Rivera', relation: 'Sibling', over18: true },
    ];
    const payload = { visitors, idempotencyKey: randomUUID() };
    await patient.post(path).send({ ...payload, visitors: [] }).expect(400);
    await patient.post(path).send({
      ...payload, visitors: [visitors[0], { ...visitors[1], over18: 'false' }],
    }).expect(400);
    await patient.get(path + '/all').expect(200, []);
    const { body: batch } = await patient.post(path).send(payload).expect(201);
    const [robin, jamie] = batch.visitors;
    expect(robin).toMatchObject({
      visitorName: 'Robin Rivera', relation: 'Friend', over18: false, status: 'sent', parentId: batch.id, position: 0,
    });
    expect(jamie).toMatchObject({
      visitorName: 'Jamie Rivera', relation: 'Sibling', over18: true, status: 'sent', parentId: batch.id, position: 1,
    });
    expect(robin.id).not.toBe(jamie.id);
    await patient.post(path).send(payload).expect(201, batch);
    await patient.post(path).send({ ...payload, visitors: visitors.toReversed() }).expect(409);
    const db = app.get(DataSource);
    expect(await db.query('SELECT id FROM visitation_request WHERE patient_id = ?', [person.id])).toEqual([{ id: batch.id }]);
    expect(await db.query('SELECT key FROM mutation_receipt WHERE key = ?', [payload.idempotencyKey]))
      .toEqual([{ key: payload.idempotencyKey }]);

    const failing = { visitors: [visitors[0], { ...visitors[1], visitorName: 'Unwritable Visitor' }], idempotencyKey: randomUUID() };
    await db.query(`CREATE TEMP TRIGGER reject_visitor BEFORE INSERT ON care_request
      WHEN NEW.visitor_name = 'Unwritable Visitor' BEGIN SELECT RAISE(ABORT, 'test visitor insert failure'); END`);
    await patient.post(path).send(failing).expect(500);
    await db.query('DROP TRIGGER reject_visitor');
    expect(await db.query('SELECT id FROM visitation_request WHERE patient_id = ?', [person.id])).toEqual([{ id: batch.id }]);
    expect(await db.query('SELECT key FROM mutation_receipt WHERE key = ?', [failing.idempotencyKey])).toEqual([]);

    await staff.put('/api/staff/requests/' + batch.id).send({ status: 'approved' }).expect(404);
    const approved = { ...robin, status: 'approved' };
    await staff.put('/api/staff/requests/' + robin.id).send({ status: 'approved' }).expect(200, approved);
    await patient.get(path + '/all').expect(200).expect(({ body }) => {
      expect(body).toHaveLength(2);
      expect(body).toEqual(expect.arrayContaining([approved, jamie]));
    });
    await staff.get('/api/patients/' + person.id + '/activity').expect(200).expect(({ body }) => {
      expect(body.entries.filter(({ kind }: { kind: string }) => kind === 'visitor-request')).toEqual([
        expect.objectContaining({ id: batch.id, visitors: [
          expect.objectContaining({ id: robin.id, status: 'approved', over18: false }),
          expect.objectContaining({ id: jamie.id, status: 'sent', over18: true }),
        ] }),
      ]);
    });
    await rollBackTo(db, VisitationBatches1795564800020.name);
    await expect(db.undoLastMigration()).rejects.toThrow('Visitation batches cannot be represented');
    await db.runMigrations();
    await patient.post(path).send(payload).expect(201, batch);

    const review = (id: string, status: string) => staff.put('/api/staff/requests/' + id).send({ status });
    const rejected = { ...jamie, status: 'rejected' };
    await review(jamie.id, 'rejected').expect(200, rejected);
    await review(jamie.id, 'rejected').expect(200, rejected);
    await review(jamie.id, 'approved').expect(409);
    await review(robin.id, 'rejected').expect(409);
    await patient.put('/api/staff/requests/' + jamie.id).send({ status: 'rejected' }).expect(403);
    await patient.get(path + '/all').expect(200).expect(({ body }) => {
      expect(body).toHaveLength(2);
      expect(body).toEqual(expect.arrayContaining([approved, rejected]));
    });
    await staff.get('/api/patients/' + person.id + '/activity').expect(200).expect(({ body }) => {
      expect(body.entries.find(({ id }: { id: string }) => id === batch.id).visitors).toEqual([
        expect.objectContaining({ id: robin.id, status: 'approved' }),
        expect.objectContaining({ id: jamie.id, status: 'rejected' }),
      ]);
    });
    await rollBackTo(db, VisitorRejections1795564800021.name);
    await expect(db.undoLastMigration()).rejects.toThrow('Rejected visitors cannot be represented');
    expect(await db.query('PRAGMA foreign_key_check')).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});
