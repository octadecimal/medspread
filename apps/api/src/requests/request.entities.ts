import type { RequestStatus, StaffMember } from '@medspread/contracts';
import { Column, Entity, ForeignKey, Index, PrimaryColumn } from 'typeorm';
import { PatientEntity } from '../patients/patient.entities';

@Entity('staff_member')
@Index('staff_member_username', ['username'], { unique: true })
export class StaffMemberEntity implements StaffMember {
  @PrimaryColumn('text') id!: string;
  @Column('text') username!: string;
  @Column('text') name!: string;
  @Column('text', { name: 'job_title' }) jobTitle!: string;
}

@Entity('care_request')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => StaffMemberEntity, ['recipientId'], ['id'], { onDelete: 'RESTRICT' })
@Index('care_request_patient', ['patientId', 'createdAt', 'id'])
@Index('care_request_recipient', ['recipientId', 'createdAt', 'id'])
export class CareRequestEntity {
  @PrimaryColumn('text') id!: string;
  @Column('text', { name: 'patient_id' }) patientId!: string;
  @Column('text', { name: 'recipient_id' }) recipientId!: string;
  @Column('text') message!: string;
  @Column('text') status!: RequestStatus;
  @Column('text', { name: 'created_at' }) createdAt!: string;
}
