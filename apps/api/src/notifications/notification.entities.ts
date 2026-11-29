import { Column, Entity, ForeignKey, Index, PrimaryColumn } from 'typeorm';
import { StaffMemberEntity } from '../requests/request.entities';
import { PatientEntity } from '../patients/patient.entities';

@Entity('notification_preference')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'CASCADE' })
export class NotificationPreferenceEntity {
  @PrimaryColumn('text', { name: 'patient_id' }) patientId!: string;
  @Column('boolean', { name: 'scheduled_doses' }) scheduledDoses!: boolean;
  @Column('boolean', { name: 'upcoming_groups', default: false }) upcomingGroups!: boolean;
  @Column('boolean') closing!: boolean;
}

@Entity('notification_device')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'CASCADE' })
@ForeignKey(() => StaffMemberEntity, ['staffId'], ['id'], { onDelete: 'CASCADE' })
@Index('notification_device_staff', ['staffId'])
@Index('notification_device_patient', ['patientId'])
@Index('notification_device_session', ['sessionKey'], { unique: true })
export class NotificationDeviceEntity {
  @PrimaryColumn('text') token!: string;
  @Column('text', { name: 'patient_id', nullable: true }) patientId!: string | null;
  @Column('text', { name: 'staff_id', nullable: true }) staffId!: string | null;
  @Column('text', { name: 'session_key' }) sessionKey!: string;
}

@Entity('notification_delivery')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'CASCADE' })
@Index('notification_delivery_expiry', ['expiresAt'])
export class NotificationDeliveryEntity {
  @PrimaryColumn('text', { name: 'patient_id' }) patientId!: string;
  @PrimaryColumn('text', { name: 'occurrence_id' }) occurrenceId!: string;
  @PrimaryColumn('text', { name: 'device_key' }) deviceKey!: string;
  @Column('integer', { name: 'expires_at' }) expiresAt!: number;
}
