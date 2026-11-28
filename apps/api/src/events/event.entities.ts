import type { EventDefinition, EventException, EventOccurrence, EventRevision } from '@medspread/contracts';
import { Column, Entity, ForeignKey, Index, PrimaryColumn } from 'typeorm';
import { MeetingEntity } from '../catalog/catalog.entities';

@Entity('scheduled_event')
@ForeignKey(() => MeetingEntity, ['id'], ['id'], { onDelete: 'RESTRICT' })
export class ScheduledEventEntity {
  @PrimaryColumn('text') id!: string;
  @Column('integer') version!: number;
}

@Entity('scheduled_event_revision')
@ForeignKey(() => ScheduledEventEntity, ['eventId'], ['id'], { onDelete: 'RESTRICT' })
@Index('scheduled_event_revision_date', ['effectiveDate'])
export class ScheduledEventRevisionEntity implements EventRevision {
  @PrimaryColumn('text', { name: 'event_id' }) eventId!: string;
  @PrimaryColumn('integer') version!: number;
  @Column('text', { name: 'effective_date' }) effectiveDate!: string;
  @Column('simple-json', { nullable: true }) definition!: EventDefinition | null;
}

@Entity('scheduled_event_exception')
@ForeignKey(() => ScheduledEventEntity, ['eventId'], ['id'], { onDelete: 'RESTRICT' })
@Index('scheduled_event_exception_date', ['date'])
export class ScheduledEventExceptionEntity implements EventException {
  @PrimaryColumn('text', { name: 'event_id' }) eventId!: string;
  @PrimaryColumn('text') date!: string;
  @Column('integer') version!: number;
  @Column('simple-json', { nullable: true }) occurrence!: EventOccurrence | null;
}
