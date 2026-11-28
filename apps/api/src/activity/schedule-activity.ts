import { randomUUID } from 'node:crypto';
import type { ScheduleActivityAction } from '@medspread/contracts';
import { Column, Entity, ForeignKey, Index, PrimaryColumn, type EntityManager } from 'typeorm';
import { DayPlanEntity } from '../days/day.entities';
import { PatientEntity } from '../patients/patient.entities';

@Entity('patient_schedule_activity')
@Index('patient_schedule_activity_recorded', ['patientId', 'recordedAt', 'id'])
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => DayPlanEntity, ['dayId'], ['id'], { onDelete: 'RESTRICT' })
export class PatientScheduleActivityEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'patient_id' }) patientId!: string;
  @Column('text', { name: 'day_id' }) dayId!: string;
  @Column('text') action!: ScheduleActivityAction;
  @Column('text', { name: 'obligation_id', nullable: true }) obligationId!: string | null;
  @Column('text', { name: 'recorded_at' }) recordedAt!: string;
}

export async function appendScheduleActivity(
  manager: EntityManager, day: Pick<DayPlanEntity, 'id' | 'patientId'>,
  action: ScheduleActivityAction, obligationId: string | null = null,
) {
  await manager.insert(PatientScheduleActivityEntity, {
    id: randomUUID(), patientId: day.patientId, dayId: day.id, action, obligationId, recordedAt: new Date().toISOString(),
  });
}
