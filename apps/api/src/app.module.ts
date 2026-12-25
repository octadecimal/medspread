import { timingSafeEqual } from 'node:crypto';
import type { RuntimeConfig } from '@medspread/contracts';
import { Controller, Get, Header, Inject, Module, Req, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PatientActivityController } from './activity/patient-activity.controller';
import { AdministrationController } from './administrations/administration.controller';
import { ALLOW_FUTURE_ADMINISTRATIONS, AdministrationService } from './administrations/administration.service';
import { GroupAttendanceController } from './attendance/group-attendance.controller';
import { GroupAttendanceService } from './attendance/group-attendance.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard, Public, SignedIn } from './auth/auth.guard';
import {
  AuthService, DEV_AUTH, HOSTED_DEV_ADMIN_PASSWORD_HASH, HOSTED_DEV_ORIGIN, HOSTED_DEV_PASSWORD_HASH, readHostedPasswordHash, type AuthRequest,
} from './auth/auth.service';
import { MedicationsController, MeetingsController } from './catalog/catalog.controllers';
import { MedicationsService } from './catalog/medications.service';
import { MeetingsService } from './catalog/meetings.service';
import { DaysController } from './days/days.controller';
import { DaysService } from './days/days.service';
import { MyDayController } from './days/my-day.controller';
import { MyDayService } from './days/my-day.service';
import { EventsController } from './events/events.controller';
import { EventsService } from './events/events.service';
import { firebasePushTransport, PUSH_TRANSPORT, webPushConfig, type PushTransport } from './notifications/firebase-push';
import { DebugNotificationsController, NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { ADMIN_USERNAME } from './patients/patient-username';
import { PatientsController } from './patients/patients.controller';
import { PatientsService } from './patients/patients.service';
import { databaseOptions } from './database/data-source';
import { DebugController } from './database/debug.controller';
import { LOCAL_DEBUG } from './database/seed-demo-clinic';
import { PatientRequestsController, StaffController } from './requests/requests.controllers';
import { RequestsService } from './requests/requests.service';
import { AutomaticSchedules } from './scheduling/automatic-schedules';
import { DEMO_MODE } from './scheduling/demo-mode';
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
    @Inject(PUSH_TRANSPORT) private readonly pushTransport: PushTransport | null,
    @Inject(DEBUG_TOOLS) private readonly debugTools: boolean,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Get()
  @SignedIn()
  @Header('Cache-Control', 'no-store')
  config(@Req() request: AuthRequest): RuntimeConfig {
    const hostedDebug = this.debugTools && !!this.auth.hostedOrigin && request.identity?.account.username === ADMIN_USERNAME;
    const webPush = this.pushTransport && webPushConfig();
    return {
      ...(webPush && { webPush }),
      allowFutureAdministrations: this.allowFutureAdministrations,
      debugTools: hostedDebug || (this.debugTools && !this.auth.hostedOrigin && request.identity?.account.role === 'staff'),
      hostedDebug,
    };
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
    GroupAttendanceService, EventsService, AutomaticSchedules,
  ],
})
export class AppModule {
  static forDatabase(database: string): DynamicModule {
    const allowFutureAdministrations = process.env.MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS === '1';
    if (allowFutureAdministrations && process.env.NODE_ENV === 'production') {
      throw new Error('MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS=1 cannot be used in production.');
    }
    const development = process.env.NODE_ENV === 'development';
    const configuredOrigin = development ? process.env.MEDSPREAD_HOSTED_DEV_ORIGIN : undefined;
    const hostedOrigin = configuredOrigin === undefined ? null : URL.parse(configuredOrigin);
    if (configuredOrigin !== undefined && (hostedOrigin?.protocol !== 'https:' || hostedOrigin.origin !== configuredOrigin)) {
      throw new Error('MEDSPREAD_HOSTED_DEV_ORIGIN must be an exact HTTPS origin without a trailing slash.');
    }
    const hostedPasswordHash = hostedOrigin ? readHostedPasswordHash(process.env.MEDSPREAD_HOSTED_DEV_PASSWORD_FILE) : null;
    const adminPasswordFile = hostedOrigin ? process.env.MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE : undefined;
    const hostedAdminPasswordHash = adminPasswordFile === undefined ? null
      : readHostedPasswordHash(adminPasswordFile, 'MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE');
    if (hostedPasswordHash && hostedAdminPasswordHash && timingSafeEqual(hostedPasswordHash, hostedAdminPasswordHash)) {
      throw new Error('MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE must contain a password distinct from the hosted demo password.');
    }
    const localDebug = allowFutureAdministrations && development && !hostedOrigin;
    const demoMode = process.env.MEDSPREAD_DEMO_MODE === '1';
    if (demoMode && !localDebug) {
      throw new Error('MEDSPREAD_DEMO_MODE=1 needs local testing mode: NODE_ENV=development, '
        + 'MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS=1 and no hosted origin.');
    }
    const hostedDebug = process.env.MEDSPREAD_HOSTED_DEBUG === '1';
    if (hostedDebug && (!hostedOrigin || !hostedAdminPasswordHash)) {
      throw new Error('MEDSPREAD_HOSTED_DEBUG=1 requires a hosted origin and separate admin password.');
    }
    const debugTools = localDebug || hostedDebug;
    return {
      module: AppModule,
      imports: [TypeOrmModule.forRoot(databaseOptions(database))],
      controllers: [
        ...(debugTools ? [DebugController] : []),
        ...(localDebug || hostedAdminPasswordHash ? [DebugNotificationsController] : []),
      ],
      providers: [
        { provide: ALLOW_FUTURE_ADMINISTRATIONS, useValue: allowFutureAdministrations },
        { provide: DEV_AUTH, useValue: development },
        { provide: HOSTED_DEV_ORIGIN, useValue: hostedOrigin },
        { provide: HOSTED_DEV_PASSWORD_HASH, useValue: hostedPasswordHash },
        { provide: HOSTED_DEV_ADMIN_PASSWORD_HASH, useValue: hostedAdminPasswordHash },
        { provide: DEBUG_TOOLS, useValue: debugTools },
        { provide: LOCAL_DEBUG, useValue: localDebug },
        { provide: DEMO_MODE, useValue: demoMode },
      ],
    };
  }
}
