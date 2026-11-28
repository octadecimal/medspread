import type { ReplacementMeal, RequestStatus, StaffMember } from '@medspread/contracts';
import { Column, Entity, ForeignKey, Index, PrimaryColumn } from 'typeorm';
import { PatientEntity } from '../patients/patient.entities';

@Entity('staff_member')
@Index('staff_member_username', ['username'], { unique: true })
export class StaffMemberEntity implements StaffMember {
  @PrimaryColumn('text') id!: string;
  @Column('text') username!: string;
  @Column('text') name!: string;
  @Column('text', { name: 'job_title' }) jobTitle!: string;
  @Column('text', { name: 'password_hash', nullable: true, select: false }) passwordHash?: string | null;
}

@Entity('visitation_request')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@Index('visitation_request_patient', ['patientId', 'createdAt', 'id'])
export class VisitationRequestEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'patient_id' }) patientId!: string;
  @Column('text', { name: 'created_at' }) createdAt!: string;
}

@Entity('care_request')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => StaffMemberEntity, ['recipientId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => VisitationRequestEntity, ['parentId'], ['id'], { onDelete: 'RESTRICT' })
@Index('care_request_visitation', ['parentId', 'position'], { unique: true })
@Index('care_request_patient', ['patientId', 'createdAt', 'id'])
@Index('care_request_recipient', ['recipientId', 'createdAt', 'id'])
export class CareRequestEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'patient_id' }) patientId!: string;
  @Column('text', { name: 'recipient_id', nullable: true }) recipientId!: string | null;
  @Column('text', { nullable: true }) message!: string | null;
  @Column('text', { name: 'meal_date', nullable: true }) mealDate!: string | null;
  @Column('text', { nullable: true }) meal!: ReplacementMeal | null;
  @Column('text', { nullable: true }) notes!: string | null;
  @Column('text', { name: 'visitor_name', nullable: true }) visitorName!: string | null;
  @Column('text', { nullable: true }) relation!: string | null;
  @Column('boolean', { name: 'over_18', nullable: true }) over18!: boolean | null;
  @Column('text', { name: 'visitation_id', nullable: true }) parentId!: string | null;
  @Column('integer', { name: 'visitation_position', nullable: true }) position!: number | null;
  @Column('text') status!: RequestStatus;
  @Column('text', { name: 'created_at' }) createdAt!: string;
}
