import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { databaseOptions } from '../src/database/data-source';
import { createApp } from '../src/main';

it('upgrades an existing database and keeps staff requests private, durable and ordered through their lifecycle', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  const folder = await mkdtemp(join(tmpdir(), 'medspread-requests-'));
  const database = join(folder, 'requests.sqlite');
  const options = databaseOptions(database);
  const legacy = new DataSource({
    ...options, migrations: Object.values(options.migrations ?? {}).filter((migration) =>
      typeof migration === 'function' && Number(migration.name.slice(-13)) <= 1795564800009),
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
    await legacy.query('INSERT INTO patient (id, name, username, version) VALUES (?, ?, ?, 1)',
      [randomUUID(), 'Alex Rivera', 'alex.rivera']);
    await legacy.destroy();
    app = await createApp(database);
    await app.init();
    const doctor = await login('test.doctor');
    const add = (name: string, jobTitle: string) => doctor.post('/api/staff').send({ name, jobTitle, ...key() }).expect(201);
    const { body: recipient } = await add('Alex Rivera', 'Care coordinator');
    const { body: other } = await add('Morgan Bell', 'Nurse');
    expect(recipient.username).not.toBe('alex.rivera');
    const { body: secondPatient } = await doctor.post('/api/patients')
      .send({ name: 'Morgan Bell', medicationWindow: null, ...key() }).expect(201);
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
    await alex.get('/api/me/requests').expect(200, []);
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
    await alex.get('/api/me/requests').expect(200, [item]);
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
    await (await login('alex.rivera')).get('/api/me/requests').expect(200, [{ ...item, status: 'completed' }]);
    await (await login(recipient.username)).get('/api/staff/requests').expect(200, [{ ...item, status: 'completed' }]);
    expect(await app.get(DataSource).query('PRAGMA foreign_key_check')).toEqual([]);
  } finally {
    if (legacy.isInitialized) await legacy.destroy();
    await app?.close();
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true, force: true });
  }
});
