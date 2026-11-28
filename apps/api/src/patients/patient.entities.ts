import type { LocalWindow, MeetingInput, Patient, RegimenMedication } from '@medspread/contracts';
import { Column, Entity, ForeignKey, Index, PrimaryColumn } from 'typeorm';
import { MedicationEntity, MeetingEntity } from '../catalog/catalog.entities';

@Entity('patient')
@Index('patient_username', ['username'], { unique: true })
export class PatientEntity implements Patient {
  @PrimaryColumn('text') id!: string;
  @Column('text') name!: string;
  @Column('text') username!: string;
  @Column('text', { name: 'password_hash', nullable: true, select: false }) passwordHash?: string | null;
  @Column('simple-json', { name: 'medication_window', nullable: true }) medicationWindow!: LocalWindow | null;
  @Column('text', { name: 'archived_at', nullable: true }) archivedAt!: string | null;
  @Column('integer') version!: number;
}

abstract class PatientRevision {
  @PrimaryColumn('text', { name: 'patient_id' }) patientId!: string;
  @PrimaryColumn('integer') version!: number;
  @Column('text', { name: 'effective_date' }) effectiveDate!: string;
}

@Entity('patient_regimen_revision')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => MedicationEntity, ['medicationId'], ['id'], { onDelete: 'RESTRICT' })
@Index('patient_regimen_effective', ['patientId', 'effectiveDate', 'version'])
export class PatientRegimenRevisionEntity extends PatientRevision {
  @Column('text', { name: 'medication_id' }) medicationId!: string;
  @Column('simple-json', { nullable: true }) rules!: RegimenMedication['rules'] | null;
  @Column('text', { name: 'regimen_start_at', nullable: true }) regimenStartAt!: string | null;
}

@Entity('patient_meeting_revision')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => MeetingEntity, ['meetingId'], ['id'], { onDelete: 'RESTRICT' })
@Index('patient_meeting_effective', ['patientId', 'effectiveDate', 'version'])
export class PatientMeetingRevisionEntity extends PatientRevision {
  @Column('text', { name: 'meeting_id' }) meetingId!: string;
  @Column('simple-json', { nullable: true }) rules!: MeetingInput | null;
}

@Entity('patient_window_revision')
@ForeignKey(() => PatientEntity, ['patientId'], ['id'], { onDelete: 'RESTRICT' })
@Index('patient_window_effective', ['patientId', 'effectiveDate', 'version'])
export class PatientWindowRevisionEntity extends PatientRevision {
  @Column('simple-json', { name: 'medication_window' }) medicationWindow!: LocalWindow;
}
