import { Controller, Delete, HttpCode, Inject, Post } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DebugOnly } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { AdministrationService } from '../administrations/administration.service';
import { MedicationsService } from '../catalog/medications.service';
import { myDayChanges } from '../days/my-day-changes';
import { seedClinicSettings } from '../settings/clinic-settings.entity';
import { seedClinicDataset, seedClinicMedications, seedClinicMeetings, seedClinicStaff } from './clinic-seed';
import { onConnection } from './connection-queue';
import { seedDevelopmentStaff } from './seed-development-staff';

@Controller('debug')
@DebugOnly()
export class DebugController {
  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MedicationsService) private readonly medications: MedicationsService,
    @Inject(AdministrationService) private readonly administration: AdministrationService,
  ) {}

  @Post('seed-clinic')
  @HttpCode(204)
  async seedClinic() {
    const patientIds = await onConnection(this.database, () => this.database.transaction((manager) =>
      seedClinicDataset(manager, this.medications, this.administration)));
    for (const patientId of patientIds) myDayChanges(this.database).next({ patientId });
  }

  @Post('seed-medications')
  @HttpCode(204)
  seedCatalog() {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      await seedClinicMedications(manager, this.medications);
    }));
  }

  @Post('seed-meetings')
  @HttpCode(204)
  seedMeetingCatalog() {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      await seedClinicMeetings(manager);
    }));
  }

  @Post('seed-staff')
  @HttpCode(204)
  seedStaff() {
    return onConnection(this.database, () => this.database.transaction(seedClinicStaff));
  }

  @Delete('database')
  @HttpCode(204)
  dropDatabase() {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      // Keep schema and migrations, and restore the ledger's deletion guards before commit.
      const guards: { sql: string }[] = await manager.query(`
        SELECT sql FROM sqlite_master WHERE type = 'trigger'
        AND name IN ('administration_event_no_delete', 'administration_discrepancy_no_delete')
      `);
      await manager.query('DROP TRIGGER administration_event_no_delete');
      await manager.query('DROP TRIGGER administration_discrepancy_no_delete');
      await manager.query('PRAGMA defer_foreign_keys = ON');
      for (const { target } of this.database.entityMetadatas) await manager.deleteAll(target);
      await seedClinicSettings(manager);
      await seedDevelopmentStaff(manager);
      await this.auth.seedHostedAdmin(manager);
      for (const { sql } of guards) await manager.query(sql);
    })).then(() => { myDayChanges(this.database).next({ revoked: true }); });
  }
}
