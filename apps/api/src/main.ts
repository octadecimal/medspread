import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

export async function createApp(database: string) {
  const app = await NestFactory.create(AppModule.forDatabase(database), { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api');
  return app;
}

async function main() {
  const configuredPort = process.env.MEDSPREAD_API_PORT ?? '3000';
  const port = Number(configuredPort);
  if (!/^\d+$/.test(configuredPort) || port < 1 || port > 65535) {
    throw new Error('MEDSPREAD_API_PORT must be an integer between 1 and 65535');
  }
  const app = await createApp(process.env.MEDSPREAD_DATABASE ?? 'medspread.sqlite');
  app.enableShutdownHooks();
  await app.listen(port, '127.0.0.1');
}

if (require.main === module) {
  void main();
}
