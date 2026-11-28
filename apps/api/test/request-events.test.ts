import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/main';

it('streams committed meals to staff and scopes private messages and patient history', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  const app = await createApp(':memory:');
  const controller = new AbortController();
  const patientPath = '/api/me/requests';
  const staffPath = '/api/staff/requests';
  const key = () => ({ idempotencyKey: randomUUID() });
  try {
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    const http = request(app.getHttpServer());
    const login = async (username: string) => {
      const { headers } = await http.post('/api/auth/login').send({ username, password: 'test' }).expect(200);
      return (headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    };
    const doctor = await login('test.doctor');
    const add = async (path: string, name: string, fields: Record<string, unknown>) => {
      const { body } = await http.post(path).set('Cookie', doctor).send({ name, ...fields, ...key() }).expect(201);
      return body as { id: string; username: string };
    };
    const patient = await add('/api/patients', 'Patient One', { password: 'test', medicationWindow: null });
    const otherPatient = await add('/api/patients', 'Patient Two', { password: 'test', medicationWindow: null });
    const staff = await add('/api/staff', 'Staff One', { jobTitle: 'Nurse' });
    const otherStaff = await add('/api/staff', 'Staff Two', { jobTitle: 'Nurse' });
    const patientCookie = await login(patient.username);
    const staffCookie = await login(staff.username);
    const otherPatientCookie = await login(otherPatient.username);
    const otherStaffCookie = await login(otherStaff.username);
    for (const path of [patientPath, staffPath]) {
      await http.get(path + '/events').expect(401);
    }
    await http.get(staffPath + '/events').set('Cookie', patientCookie).expect(403);
    await http.get(patientPath + '/events').set('Cookie', staffCookie).expect(403);

    const open = async (path: string, cookie: string, query = '') => {
      const response = await fetch('http://127.0.0.1:' + port + path + '/events' + query, {
        headers: { cookie },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6_000)]),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      expect(response.headers.get('cache-control')).toContain('no-store');
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      return async () => {
        while (!buffer.includes('\n\n')) {
          const { value, done } = await reader.read();
          if (done) return null;
          buffer += value;
        }
        const boundary = buffer.indexOf('\n\n');
        const event = buffer.slice(0, boundary).trimStart();
        buffer = buffer.slice(boundary + 2);
        return event;
      };
    };
    const own = await open(patientPath, patientCookie);
    const assigned = await open(staffPath + '/all', staffCookie);
    const dashboard = await open(staffPath, staffCookie);
    const unrelatedPatient = await open(patientPath, otherPatientCookie, '?patientId=' + patient.id);
    const unrelatedStaff = await open(staffPath + '/all', otherStaffCookie, '?staffId=' + staff.id);
    for (const next of [own, assigned, dashboard, unrelatedPatient, unrelatedStaff]) {
      expect(await next()).toBe(': connected');
    }
    const expectChange = async (next: typeof own) => {
      expect(await next()).toMatch(/^event: changed\n(?:id: \d+\n)?data: $/);
    };
    const payload = { recipientId: staff.id, message: 'Private message', ...key() };
    await http.post(patientPath).set('Cookie', patientCookie).send({ ...payload, recipientId: randomUUID() }).expect(404);
    const { body: item } = await http.post(patientPath).set('Cookie', patientCookie).send(payload).expect(201);
    await Promise.all([expectChange(own), expectChange(assigned), expectChange(dashboard)]);
    await http.get(staffPath).set('Cookie', staffCookie).expect(200, [item]);
    await http.post(patientPath).set('Cookie', patientCookie).send(payload).expect(201);

    const update = (cookie: string, status: string) =>
      http.put(staffPath + '/' + item.id).set('Cookie', cookie).send({ status });
    await update(otherStaffCookie, 'in-progress').expect(404);
    await update(staffCookie, 'completed').expect(409);
    await update(staffCookie, 'in-progress').expect(200);
    await Promise.all([expectChange(own), expectChange(assigned), expectChange(dashboard)]);
    await update(staffCookie, 'in-progress').expect(200);
    await update(staffCookie, 'completed').expect(200);
    await Promise.all([expectChange(own), expectChange(assigned), expectChange(dashboard)]);
    await http.get(patientPath).set('Cookie', patientCookie).expect(200, [{ ...item, status: 'completed' }]);

    const mealPayload = { meal: 'Hamburger', mealDate: '2026-11-28', ...key() };
    const { body: meal } = await http.post(patientPath).set('Cookie', patientCookie).send(mealPayload).expect(201);
    await Promise.all([expectChange(own), expectChange(assigned), expectChange(unrelatedStaff)]);
    await http.post(patientPath).set('Cookie', patientCookie).send(mealPayload).expect(201, meal);
    await http.put(staffPath + '/' + meal.id).set('Cookie', otherStaffCookie).send({ status: 'in-progress' }).expect(200);
    await Promise.all([expectChange(own), expectChange(assigned), expectChange(unrelatedStaff)]);

    for (const cookie of [patientCookie, staffCookie, otherPatientCookie, otherStaffCookie]) {
      await http.post('/api/auth/logout').set('Cookie', cookie).expect(204);
    }
    for (const next of [own, assigned, dashboard, unrelatedPatient, unrelatedStaff]) {
      expect(await next()).toBeNull();
    }
  } finally {
    controller.abort();
    await app.close();
    vi.unstubAllEnvs();
  }
}, 10_000);
