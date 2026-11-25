import { Controller, Get, Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdministrationController } from './administrations/administration.controller';
import { AdministrationService } from './administrations/administration.service';
import { MedicationsController, MeetingsController } from './catalog/catalog.controllers';
import { MedicationsService } from './catalog/medications.service';
import { MeetingsService } from './catalog/meetings.service';
import { DaysController } from './days/days.controller';
import { DaysService } from './days/days.service';
import { PatientsController } from './patients/patients.controller';
import { PatientsService } from './patients/patients.service';
import { databaseOptions } from './database/data-source';
import { SchedulingModule } from './scheduling/scheduling.module';
import { ClinicSettingsController, ClinicSettingsService } from './settings/clinic-settings.controller';

@Controller('health')
class HealthController {
  @Get()
  health() {
    return { status: 'ok' };
  }
}

@Module({
  imports: [SchedulingModule],
  controllers: [HealthController, ClinicSettingsController, MedicationsController, MeetingsController, PatientsController, DaysController, AdministrationController],
  providers: [ClinicSettingsService, MedicationsService, MeetingsService, PatientsService, DaysService, AdministrationService],
})
export class AppModule {
  static forDatabase(database: string): DynamicModule {
    return { module: AppModule, imports: [TypeOrmModule.forRoot(databaseOptions(database))] };
  }
}
