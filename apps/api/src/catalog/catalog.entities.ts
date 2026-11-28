import { Column, Entity, ForeignKey, Index, PrimaryColumn, Unique } from 'typeorm';
import type { MeetingInput, Weekday, WindowTimingPreference } from '@medspread/contracts';

@Entity('medication')
export class MedicationEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text') name!: string;
  @Column('text', { name: 'strength_form' }) strengthForm!: string;
  @Column('text', { name: 'dose_instructions' }) doseInstructions!: string;
  @Column('integer', { name: 'required_count' }) requiredCount!: number;
  @Column('integer', { name: 'daily_maximum' }) dailyMaximum!: number;
  @Column('text', { name: 'window_timing_preference', default: 'any' }) windowTimingPreference!: WindowTimingPreference;
  @Column('integer', { name: 'min_interval_minutes', nullable: true }) minIntervalMinutes!: number | null;
  @Column('integer', { name: 'max_interval_minutes', nullable: true }) maxIntervalMinutes!: number | null;
  @Column('text', { name: 'archived_at', nullable: true }) archivedAt!: string | null;
}

@Entity('medication_window')
@ForeignKey(() => MedicationEntity, ['medicationId'], ['id'], { onDelete: 'RESTRICT' })
export class MedicationWindowEntity {
  @PrimaryColumn('text', { name: 'medication_id' }) medicationId!: string;
  @PrimaryColumn('integer') position!: number;
  @Column('text') start!: string;
  @Column('text') end!: string;
}

@Entity('medication_fixed_time')
@ForeignKey(() => MedicationEntity, ['medicationId'], ['id'], { onDelete: 'RESTRICT' })
@Unique(['medicationId', 'time'])
export class MedicationFixedTimeEntity {
  @PrimaryColumn('text', { name: 'medication_id' }) medicationId!: string;
  @PrimaryColumn('integer') position!: number;
  @Column('text') time!: string;
}

@Entity('medication_separation')
@ForeignKey(() => MedicationEntity, ['medicationId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => MedicationEntity, ['otherMedicationId'], ['id'], { onDelete: 'RESTRICT' })
@Index('medication_separation_target', ['otherMedicationId'])
export class MedicationSeparationEntity {
  @PrimaryColumn('text', { name: 'medication_id' }) medicationId!: string;
  @PrimaryColumn('text', { name: 'other_medication_id' }) otherMedicationId!: string;
  @Column('integer') position!: number;
  @Column('integer', { name: 'minimum_minutes' }) minimumMinutes!: number;
}

@Entity('meeting')
export class MeetingEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text') name!: string;
  @Column('text', { name: 'start_time' }) startTime!: string;
  @Column('integer', { name: 'duration_minutes' }) durationMinutes!: number;
  @Column('simple-json', { nullable: true }) weekdays!: Weekday[] | null;
  @Column('text', { name: 'archived_at', nullable: true }) archivedAt!: string | null;
}

export function meetingRules({ name, startTime, durationMinutes, weekdays }: MeetingEntity): MeetingInput {
  return { name, startTime, durationMinutes, ...(weekdays ? { weekdays } : {}) };
}
