import type { DataSourceOptions } from 'typeorm';
import { ScheduledEventEntity, ScheduledEventExceptionEntity, ScheduledEventRevisionEntity } from '../events/event.entities';
import { CustomEvents1795564800018 } from './migrations/CustomEvents';
import { PatientScheduleActivityEntity } from '../activity/schedule-activity';
import { PatientScheduleActivity1795564800016 } from './migrations/PatientScheduleActivity';
import { AdministrationDiscrepancyEntity, AdministrationEventEntity } from '../administrations/administration.entities';
import { GroupAttendanceEntity } from '../attendance/group-attendance.entity';
import { GroupAttendance1795564800014 } from './migrations/GroupAttendance';
import { AdministrationLedger1795564800003 } from './migrations/AdministrationLedger';
import { DayScheduleFrom1795564800006 } from './migrations/DayScheduleFrom';
import { MeetingWeekdays1795564800017 } from './migrations/MeetingWeekdays';
import { MedicationWindowTiming1795564800008 } from './migrations/MedicationWindowTiming';
import { OptionalAdministrationDetails1795564800004 } from './migrations/OptionalAdministrationDetails';
import { ZeroRequiredMedicationCount1795564800005 } from './migrations/ZeroRequiredMedicationCount';
import {
  MedicationEntity, MedicationFixedTimeEntity, MedicationSeparationEntity, MedicationWindowEntity, MeetingEntity,
} from '../catalog/catalog.entities';
import { ClinicSettingsEntity } from '../settings/clinic-settings.entity';
import { DayMeetingEntity, DayMedicationEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { PatientEntity, PatientMeetingRevisionEntity, PatientRegimenRevisionEntity, PatientWindowRevisionEntity } from '../patients/patient.entities';
import { MutationReceiptEntity } from './versioned-write';
import { PatientDays1795564800001 } from './migrations/PatientDays';
import { PatientPasswords1795564800017 } from './migrations/PatientPasswords';
import { PatientUsernames1795564800009 } from './migrations/PatientUsernames';
import { Initial1795564800000 } from './migrations/Initial';
import { ScheduleProposals1795564800002 } from './migrations/ScheduleProposals';
import { ScheduleProposalEntity } from '../scheduling/schedule-proposal.entity';
import { ScopedAdministrationReplan1795564800007 } from './migrations/ScopedAdministrationReplan';
import { NotificationDeliveryEntity, NotificationDeviceEntity, NotificationPreferenceEntity } from '../notifications/notification.entities';
import { PatientNotifications1795564800010 } from './migrations/PatientNotifications';
import { SplitReminderPreferences1795564800011 } from './migrations/SplitReminderPreferences';
import { CareRequests1795564800010 } from './migrations/CareRequests';
import { MealReplacementRequests1795564800012 } from './migrations/MealReplacementRequests';
import { CorrectionMedicationSnapshot1795564800013 } from './migrations/CorrectionMedicationSnapshot';
import { ScheduleOverrides1795564800015 } from './migrations/ScheduleOverrides';
import { VisitorRequests1795564800019 } from './migrations/VisitorRequests';
import { VisitationBatches1795564800020 } from './migrations/VisitationBatches';
import { VisitorRejections1795564800021 } from './migrations/VisitorRejections';
import { RequestNotifications1795564800023 } from './migrations/RequestNotifications';
import { StaffPasswords1795564800022 } from './migrations/StaffPasswords';
import { CareRequestEntity, StaffMemberEntity, VisitationRequestEntity } from '../requests/request.entities';

export function databaseOptions(database: string): DataSourceOptions {
  return {
    type: 'better-sqlite3',
    database,
    synchronize: false,
    migrationsRun: true,
    prepareDatabase: (connection: { pragma: (sql: string) => unknown }) => {
      connection.pragma('foreign_keys = ON');
    },
    entities: [
      ClinicSettingsEntity, MedicationEntity, MedicationFixedTimeEntity,
      MedicationSeparationEntity, MedicationWindowEntity, MeetingEntity,
      PatientEntity, PatientRegimenRevisionEntity, PatientMeetingRevisionEntity, PatientWindowRevisionEntity,
      DayPlanEntity, DayMedicationEntity, DayMeetingEntity, DoseObligationEntity, MutationReceiptEntity, ScheduleProposalEntity,
      AdministrationEventEntity, AdministrationDiscrepancyEntity, StaffMemberEntity, CareRequestEntity, VisitationRequestEntity,
      NotificationDeliveryEntity, NotificationDeviceEntity, NotificationPreferenceEntity,
      GroupAttendanceEntity,
      PatientScheduleActivityEntity,
      ScheduledEventExceptionEntity, ScheduledEventRevisionEntity, ScheduledEventEntity,
    ],
    migrations: [
      Initial1795564800000, PatientDays1795564800001, ScheduleProposals1795564800002,
      AdministrationLedger1795564800003, OptionalAdministrationDetails1795564800004, ZeroRequiredMedicationCount1795564800005,
      DayScheduleFrom1795564800006,
      ScopedAdministrationReplan1795564800007,
      MedicationWindowTiming1795564800008,
      PatientUsernames1795564800009,
      CareRequests1795564800010,
      PatientNotifications1795564800010,
      SplitReminderPreferences1795564800011,
      MealReplacementRequests1795564800012,
      CorrectionMedicationSnapshot1795564800013,
      GroupAttendance1795564800014,
      ScheduleOverrides1795564800015,
      PatientScheduleActivity1795564800016,
      // Both 0017 migrations shipped independently; preserve their names for existing databases.
      PatientPasswords1795564800017,
      MeetingWeekdays1795564800017,
      CustomEvents1795564800018,
      VisitorRequests1795564800019,
      VisitationBatches1795564800020,
      VisitorRejections1795564800021,
      StaffPasswords1795564800022,
      RequestNotifications1795564800023,
    ],
  };
}
