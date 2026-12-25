import { type INestApplication, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AdministrationService } from '../administrations/administration.service';
import { MedicationsService } from '../catalog/medications.service';
import { PatientEntity } from '../patients/patient.entities';
import { seedClinicDataset } from './clinic-seed';
import { onConnection } from './connection-queue';

/** True where the local Debug tools are available: testing mode in development, outside hosted mode. */
export const LOCAL_DEBUG = Symbol('LOCAL_DEBUG');

/**
 * Gives an empty local testing database the demo clinic, unless MEDSPREAD_SEED_DEMO=0.
 * The seed is one transaction, so a failure leaves nothing behind and the API starts anyway.
 */
export async function seedDemoClinic(app: INestApplication) {
  if (!app.get<boolean>(LOCAL_DEBUG) || process.env.MEDSPREAD_SEED_DEMO === '0') return;
  const database = app.get(DataSource);
  const medications = app.get(MedicationsService);
  const administration = app.get(AdministrationService);
  try {
    await onConnection(database, () => database.transaction(async (manager) => {
      if (await manager.count(PatientEntity) === 0) await seedClinicDataset(manager, medications, administration);
    }));
  } catch (error) {
    new Logger('DemoClinic').warn(
      `Could not seed the demo clinic, so the API is starting without it. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
