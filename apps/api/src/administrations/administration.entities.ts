import type { AdministrationDiscrepancyRule, AdministrationEvent } from '@medspread/contracts';
import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { DoseObligationEntity } from '../days/day.entities';

@Entity('administration_event')
@ForeignKey(() => DoseObligationEntity, ['obligationId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => AdministrationEventEntity, ['supersedesEventId'], ['id'], { onDelete: 'RESTRICT' })
@Unique(['obligationId', 'sequence'])
export class AdministrationEventEntity implements Omit<AdministrationEvent, 'discrepancies'> {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'obligation_id' }) obligationId!: string;
  @Column('integer') sequence!: number;
  @Column('text') kind!: AdministrationEvent['kind'];
  @Column('text') status!: AdministrationEvent['status'];
  @Column('text', { name: 'occurred_at', nullable: true }) occurredAt!: string | null;
  @Column('text', { name: 'receiving_date', nullable: true }) receivingDate!: string | null;
  @Column('text', { name: 'planned_at', nullable: true }) plannedAt!: string | null;
  @Column('text', { name: 'recorded_at' }) recordedAt!: string;
  @Column('text', { name: 'staff_display_name' }) staffDisplayName!: string;
  @Column('text', { nullable: true }) reason!: string | null;
  @Column('text', { name: 'supersedes_event_id', nullable: true, unique: true }) supersedesEventId!: string | null;
  @Column('text', { name: 'correction_medication_name', nullable: true }) correctionMedicationName!: string | null;
  @Column('text', { name: 'correction_strength_form', nullable: true }) correctionStrengthForm!: string | null;
}

@Entity('administration_discrepancy')
@ForeignKey(() => AdministrationEventEntity, ['eventId'], ['id'], { onDelete: 'RESTRICT' })
export class AdministrationDiscrepancyEntity {
  @PrimaryColumn('text', { name: 'event_id' }) eventId!: string;
  @PrimaryColumn('text', { name: 'rule_id' }) ruleId!: AdministrationDiscrepancyRule;
}
