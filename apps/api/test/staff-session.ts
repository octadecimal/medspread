import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

export async function staffSession(app: INestApplication) {
  const api = request.agent(app.getHttpServer());
  await api.post('/api/auth/login').send({ username: 'test.doctor', password: 'test' }).expect(200);
  return api;
}
