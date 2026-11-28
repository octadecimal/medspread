import type { RuntimeConfig } from '@medspread/contracts';
import { Controller, Get, Header, Inject, Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PatientActivityController } from './activity/patient-activity.controller';
import { AdministrationController } from './administrations/administration.controller';
import { ALLOW_FUTURE_ADMINISTRATIONS, AdministrationService } from './administrations/administration.service';
import { GroupAttendanceController } from './attendance/group-attendance.controller';
import { GroupAttendanceService } from './attendance/group-attendance.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard, Public } from './auth/auth.guard';
import { AuthService, DEV_AUTH } from './auth/auth.service';
import { MedicationsController, MeetingsController } from './catalog/catalog.controllers';
import { MedicationsService } from './catalog/medications.service';
import { MeetingsService } from './catalog/meetings.service';
import { DaysController } from './days/days.controller';
import { DaysService } from './days/days.service';
import { MyDayController } from './days/my-day.controller';
import { MyDayService } from './days/my-day.service';
import { EventsController } from './events/events.controller';
import { EventsService } from './events/events.service';
import { firebasePushTransport, PUSH_TRANSPORT } from './notifications/firebase-push';
import { DebugNotificationsController, NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { PatientsController } from './patients/patients.controller';
import { PatientsService } from './patients/patients.service';
import { databaseOptions } from './database/data-source';
import { DebugController } from './database/debug.controller';
import { PatientRequestsController, StaffController } from './requests/requests.controllers';
import { RequestsService } from './requests/requests.service';
import { SchedulingModule } from './scheduling/scheduling.module';
import { ClinicSettingsController, ClinicSettingsService } from './settings/clinic-settings.controller';

@Controller('health')
class HealthController {
  @Get()
  @Public()
  health() {
    return { status: 'ok' };
  }
}

const DEBUG_TOOLS = Symbol('DEBUG_TOOLS');

@Controller('runtime-config')
class RuntimeConfigController {
  constructor(
    @Inject(ALLOW_FUTURE_ADMINISTRATIONS) private readonly allowFutureAdministrations: boolean,
    @Inject(DEBUG_TOOLS) private readonly debugTools: boolean,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  config(): RuntimeConfig {
    return { allowFutureAdministrations: this.allowFutureAdministrations, debugTools: this.debugTools };
  }
}

@Module({
  imports: [SchedulingModule],
  controllers: [
    HealthController, RuntimeConfigController, ClinicSettingsController, MedicationsController, MeetingsController,
    PatientsController, DaysController, AdministrationController, AuthController, MyDayController, NotificationsController,
    PatientRequestsController, StaffController,
    GroupAttendanceController,
    PatientActivityController, EventsController,
  ],
  providers: [
    ClinicSettingsService, MedicationsService, MeetingsService, PatientsService, DaysService, AdministrationService,
    AuthService, MyDayService, NotificationsService, RequestsService, { provide: APP_GUARD, useClass: AuthGuard },
    { provide: PUSH_TRANSPORT, useFactory: firebasePushTransport },
    GroupAttendanceService, EventsService,
  ],
})
export class AppModule {
  static forDatabase(database: string): DynamicModule {
    const allowFutureAdministrations = process.env.MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS === '1';
    if (allowFutureAdministrations && process.env.NODE_ENV === 'production') {
      throw new Error('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS=1 cannot be used in production.');
    }
    const development = process.env.NODE_ENV === 'development';
    const debugTools = allowFutureAdministrations && development;
    return {
      module: AppModule,
      imports: [TypeOrmModule.forRoot(databaseOptions(database))],
      controllers: debugTools ? [DebugController, DebugNotificationsController] : [],
      providers: [
        { provide: ALLOW_FUTURE_ADMINISTRATIONS, useValue: allowFutureAdministrations },
        { provide: DEV_AUTH, useValue: development },
        { provide: DEBUG_TOOLS, useValue: debugTools },
      ],
    };
  }
}
