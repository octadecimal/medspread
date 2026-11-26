import type {
  DayPlan, DoseObligation, DoseStatus, LocalWindow, MedicationInput, MeetingInput, RegimenMedication, ScheduleCarryForward, ScheduleDay,
} from '@medspread/contracts';
import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { MedicationEntity, MeetingEntity } from '../catalog/catalog.entities';
import { PatientEntity } from '../patients/patient.entities';

@Entity('day_plan')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@Unique(['patientId', 'date'])
export class DayPlanEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'patient_id' }) patientId!: string;
  @Column('text') date!: string;
  @Column('text') timezone!: string;
  @Column('integer') version!: number;
  @Column('simple-json', { name: 'medication_window' }) medicationWindow!: LocalWindow;
  @Column('text', { name: 'window_source' }) windowSource!: DayPlan['windowSource'];
  @Column('text', { name: 'schedule_status', default: 'draft' }) scheduleStatus!: DayPlan['scheduleStatus'];
  @Column('simple-json', { name: 'schedule_carry_forward', default: '[]' }) scheduleCarryForward!: ScheduleCarryForward[];
  @Column('text', { name: 'schedule_from', nullable: true }) scheduleFrom!: string | null;
}

export type StoredScheduleDay = DayPlanEntity & ScheduleDay;

abstract class DayAssignment {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'day_id' }) dayId!: string;
  @Column('boolean') overridden!: boolean;
}

@Entity('day_medication')
@ForeignKey(() => DayPlanEntity, ['dayId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => MedicationEntity, ['medicationId'], ['id'], { onDelete: 'RESTRICT' })
@Unique(['dayId', 'medicationId'])
export class DayMedicationEntity extends DayAssignment {
  @Column('text', { name: 'medication_id' }) medicationId!: string;
  @Column('simple-json', { nullable: true }) rules!: MedicationInput | null;
  @Column('text', { name: 'regimen_start_at', nullable: true }) regimenStartAt!: string | null;
}

@Entity('day_meeting')
@ForeignKey(() => DayPlanEntity, ['dayId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => MeetingEntity, ['meetingId'], ['id'], { onDelete: 'RESTRICT' })
@Unique(['dayId', 'meetingId'])
export class DayMeetingEntity extends DayAssignment {
  @Column('text', { name: 'meeting_id' }) meetingId!: string;
  @Column('simple-json', { nullable: true }) rules!: MeetingInput | null;
}

@Entity('dose_obligation')
@ForeignKey(() => DayMedicationEntity, ['dayMedicationId'], ['id'], { onDelete: 'RESTRICT' })
@Unique(['dayMedicationId', 'ordinal'])
export class DoseObligationEntity implements DoseObligation {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'day_medication_id' }) dayMedicationId!: string;
  @Column('integer') ordinal!: number;
  @Column('simple-json') medication!: RegimenMedication;
  @Column('text') status!: DoseStatus;
  @Column('text', { name: 'original_scheduled_at', nullable: true }) originalScheduledAt!: string | null;
  @Column('text', { name: 'current_planned_at', nullable: true }) currentPlannedAt!: string | null;
  @Column('text', { name: 'pinned_at', nullable: true }) pinnedAt!: string | null;
  @Column('text', { name: 'cancellation_reason', nullable: true }) cancellationReason!: string | null;
}
