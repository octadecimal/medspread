import type { GroupAttendanceStatus } from '@medspread/contracts';
import { Column, Entity, ForeignKey, Index, PrimaryColumn } from 'typeorm';
import { DayMeetingEntity } from '../days/day.entities';

@Entity('group_attendance')
@ForeignKey(() => DayMeetingEntity, ['assignmentId'], ['id'], { onDelete: 'RESTRICT' })
@Index('group_attendance_date', ['date'])
export class GroupAttendanceEntity {
  @PrimaryColumn('text', { name: 'assignment_id' }) assignmentId!: string;
  @PrimaryColumn('text', { name: 'session_id' }) sessionId!: string;
  @Column('text') date!: string;
  @Column('text') timezone!: string;
  @Column('text', { name: 'start_time' }) startTime!: string;
  @Column('integer', { name: 'duration_minutes' }) durationMinutes!: number;
  @Column('text') status!: GroupAttendanceStatus;
  @Column('integer') version!: number;
}
