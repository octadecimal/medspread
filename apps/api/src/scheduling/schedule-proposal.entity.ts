import type { ScheduleOverrides, ScheduleResult } from '@medspread/contracts';
import { Column, Entity, ForeignKey, PrimaryColumn } from 'typeorm';
import { DayPlanEntity } from '../days/day.entities';

@Entity('schedule_proposal')
@ForeignKey(() => DayPlanEntity, ['dayId'], ['id'], { onDelete: 'RESTRICT' })
export class ScheduleProposalEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'day_id' }) dayId!: string;
  @Column('text', { name: 'created_at' }) createdAt!: string;
  @Column('text', { name: 'context_fingerprint' }) contextFingerprint!: string;
  @Column('text', { name: 'schedule_from', nullable: true }) scheduleFrom!: string | null;
  @Column('text', { name: 'administration_event_id', nullable: true }) administrationEventId!: string | null;
  @Column('simple-json', { nullable: true }) overrides!: ScheduleOverrides | null;
  @Column('real', { name: 'solver_ms' }) solverMs!: number;
  @Column('simple-json') result!: ScheduleResult;
}
