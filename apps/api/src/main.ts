import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { seedDemoClinic } from './database/seed-demo-clinic';
import { AutomaticSchedules } from './scheduling/automatic-schedules';

export async function createApp(database: string) {
  const app = await NestFactory.create(AppModule.forDatabase(database), { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api');
  return app;
}

/** The app as the launcher starts it, ready to listen. */
export async function launchApp(database: string) {
  const app = await createApp(database);
  await app.init();
  // Finish the demo seed before anything, including background work, reads patients.
  await seedDemoClinic(app);
  return app;
}

async function main() {
  const configuredPort = process.env.MEDSPREAD_API_PORT ?? '3000';
  const port = Number(configuredPort);
  if (!/^\d+$/.test(configuredPort) || port < 1 || port > 65535) {
    throw new Error('MEDSPREAD_API_PORT must be an integer between 1 and 65535');
  }
  const app = await launchApp(process.env.MEDSPREAD_DATABASE ?? 'medspread.sqlite');
  app.enableShutdownHooks();
  await app.listen(port, '127.0.0.1');
  // Started here rather than in createApp, so tests that build their own days have no background run.
  app.get(AutomaticSchedules).start();
}

if (require.main === module) {
  void main();
}
