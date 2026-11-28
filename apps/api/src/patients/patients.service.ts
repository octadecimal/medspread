import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  AssignedMeeting, AssignmentEdit, IdempotentWrite, LocalWindow, NewPatientInput, Patient, PatientInput,
  PatientMeetings, PatientRegimen, RegimenEdit, RegimenMedication, VersionedWrite,
} from '@medspread/contracts';
import { defaultPatientUsername } from '@medspread/contracts';
import { hashPatientPassword, verifyPatientPassword } from '../auth/patient-password';
import { DataSource, type EntityManager, LessThanOrEqual } from 'typeorm';
import { MedicationEntity, meetingRules } from '../catalog/catalog.entities';
import { MedicationsService, checkSeparationTargets } from '../catalog/medications.service';
import { onConnection } from '../database/connection-queue';
import { checkVersion, idempotentWrite } from '../database/versioned-write';
import { catalogMeetings } from '../events/event-occurrences';
import { NotificationDeviceEntity } from '../notifications/notification.entities';
import { badFields } from '../validation';
import { ADMIN_USERNAME, allocatePatientUsername, usedAccountUsernames } from './patient-username';
import {
  PatientEntity, PatientMeetingRevisionEntity, PatientRegimenRevisionEntity, PatientWindowRevisionEntity,
} from './patient.entities';

export async function findPatient(manager: EntityManager, id: string) {
  const patient = await manager.findOneBy(PatientEntity, { id });
  if (!patient) throw new NotFoundException('Patient not found.');
  return patient;
}

export function requireActivePatient(patient: Patient) {
  if (patient.archivedAt) throw new ConflictException('This patient is archived.');
}

export async function patientRegimen(manager: EntityManager, patientId: string, date: string): Promise<RegimenMedication[]> {
  const revisions = await manager.find(PatientRegimenRevisionEntity, {
    where: { patientId, effectiveDate: LessThanOrEqual(date) },
    order: { effectiveDate: 'DESC', version: 'DESC' },
  });
  return Array.from(Map.groupBy(revisions, (row) => row.medicationId).values()).flatMap(([row]) =>
    row?.rules ? [{ medicationId: row.medicationId, rules: row.rules, regimenStartAt: row.regimenStartAt }] : [],
  ).sort((a, b) => a.medicationId.localeCompare(b.medicationId));
}

export async function patientMeetings(manager: EntityManager, patientId: string, date: string): Promise<AssignedMeeting[]> {
  const revisions = await manager.find(PatientMeetingRevisionEntity, {
    where: { patientId, effectiveDate: LessThanOrEqual(date) },
    order: { effectiveDate: 'DESC', version: 'DESC' },
  });
  return Array.from(Map.groupBy(revisions, (row) => row.meetingId).values()).flatMap(([row]) =>
    row?.rules ? [{ meetingId: row.meetingId, rules: row.rules }] : [],
  ).sort((a, b) => a.meetingId.localeCompare(b.meetingId));
}

async function advancePatient(manager: EntityManager, patient: Patient) {
  patient.version += 1;
  await manager.update(PatientEntity, patient.id, { version: patient.version });
}

export async function addRegimenRevision(
  manager: EntityManager, patient: Patient, effectiveDate: string, medicationId: string, value: RegimenMedication | null,
) {
  await advancePatient(manager, patient);
  await manager.insert(PatientRegimenRevisionEntity, {
    patientId: patient.id, version: patient.version, effectiveDate, medicationId,
    rules: value?.rules ?? null, regimenStartAt: value?.regimenStartAt ?? null,
  });
}

export async function addMeetingRevision(
  manager: EntityManager, patient: Patient, effectiveDate: string, meetingId: string, value: AssignedMeeting | null,
) {
  await advancePatient(manager, patient);
  await manager.insert(PatientMeetingRevisionEntity, {
    patientId: patient.id, version: patient.version, effectiveDate, meetingId, rules: value?.rules ?? null,
  });
}

export async function addWindowRevision(
  manager: EntityManager, patient: Patient, effectiveDate: string, medicationWindow: LocalWindow,
) {
  await advancePatient(manager, patient);
  await manager.insert(PatientWindowRevisionEntity, {
    patientId: patient.id, version: patient.version, effectiveDate, medicationWindow,
  });
}

export async function validateMedicationSource(manager: EntityManager, id: string, existing: boolean) {
  const medication = await manager.findOneBy(MedicationEntity, { id });
  if (!medication || (medication.archivedAt && !existing)) {
    badFields([{ field: 'medicationId', message: medication ? 'Choose an active medication.' : 'Medication does not exist.' }]);
  }
}

export async function resolveMeeting(
  manager: EntityManager, input: AssignmentEdit, current?: AssignedMeeting,
): Promise<AssignedMeeting | null> {
  const { meetingId, value } = input;
  const catalog = await catalogMeetings(manager).andWhere('meeting.id = :meetingId', { meetingId }).getOne();
  if (!catalog || (catalog.archivedAt && !current && value !== null)) {
    badFields([{ field: 'meetingId', message: catalog ? 'Choose an active event.' : 'Event does not exist.' }]);
  }
  if (value === null) return null;
  return { meetingId, rules: value ?? current?.rules ?? meetingRules(catalog) };
}

@Injectable()
export class PatientsService {
  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(MedicationsService) private readonly medications: MedicationsService,
  ) {}

  list(): Promise<Patient[]> {
    return onConnection(this.database, () => this.database.manager.find(PatientEntity, { order: { name: 'ASC', id: 'ASC' } }));
  }

  get(id: string): Promise<Patient> {
    return onConnection(this.database, () => findPatient(this.database.manager, id));
  }

  create({ password, ...input }: Omit<NewPatientInput, 'password'> & IdempotentWrite & { password?: string }): Promise<Patient> {
    return idempotentWrite<Patient>(this.database, 'patient:create', input, async (manager) => {
      if (!password) badFields([{ field: 'password', message: 'Enter a password.' }]);
      const { name, medicationWindow } = input;
      const used = await usedAccountUsernames(manager);
      if (input.username && (used.has(input.username) || input.username === ADMIN_USERNAME)) {
        badFields([{ field: 'username', message: 'This username is already taken.' }]);
      }
      const username = input.username ?? allocatePatientUsername(defaultPatientUsername(name), used);
      const patient = { id: randomUUID(), name, username, medicationWindow, version: 1, archivedAt: null };
      await manager.insert(PatientEntity, { ...patient, passwordHash: await hashPatientPassword(password) });
      return patient;
    }, async (manager, receipt) => {
      const patient = await manager.findOne(PatientEntity, { select: { id: true, passwordHash: true }, where: { id: receipt.id } });
      const hash = patient?.passwordHash;
      if (hash ? !password || !await verifyPatientPassword(password, hash) : password !== undefined) {
        throw new ConflictException('This idempotency key has already been used for a different request.');
      }
    });
  }

  update(id: string, input: PatientInput & VersionedWrite): Promise<Patient> {
    return idempotentWrite(this.database, 'patient:update:' + id, input, async (manager, changed) => {
      const patient = await findPatient(manager, id);
      checkVersion(patient.version, input.expectedVersion);
      requireActivePatient(patient);
      patient.name = input.name;
      patient.medicationWindow = input.medicationWindow;
      changed(id);
      patient.version += 1;
      return manager.save(PatientEntity, patient);
    });
  }

  archive(id: string, input: VersionedWrite): Promise<Patient> {
    return idempotentWrite(this.database, 'patient:archive:' + id, input, async (manager, changed) => {
      const patient = await findPatient(manager, id);
      checkVersion(patient.version, input.expectedVersion);
      if (patient.archivedAt) return patient;
      patient.archivedAt = new Date().toISOString();
      await manager.delete(NotificationDeviceEntity, { patientId: id });
      changed(id, true);
      patient.version += 1;
      return manager.save(PatientEntity, patient);
    });
  }

  regimen(id: string, date: string): Promise<PatientRegimen> {
    return onConnection(this.database, async () => {
      const patient = await findPatient(this.database.manager, id);
      return { version: patient.version, medications: await patientRegimen(this.database.manager, id, date) };
    });
  }

  meetings(id: string, date: string): Promise<PatientMeetings> {
    return onConnection(this.database, async () => {
      const patient = await findPatient(this.database.manager, id);
      return { version: patient.version, meetings: await patientMeetings(this.database.manager, id, date) };
    });
  }

  editRegimen(id: string, date: string, input: RegimenEdit & VersionedWrite): Promise<PatientRegimen> {
    return idempotentWrite(this.database, ['patient:regimen', id, date].join(':'), input, async (manager, changed) => {
      const patient = await findPatient(manager, id);
      checkVersion(patient.version, input.expectedVersion);
      requireActivePatient(patient);
      const current = (await patientRegimen(manager, id, date)).find((row) => row.medicationId === input.medicationId);
      const value = await this.resolveMedication(manager, input, current);
      await addRegimenRevision(manager, patient, date, input.medicationId, value);
      changed(id);
      return { version: patient.version, medications: await patientRegimen(manager, id, date) };
    });
  }

  editMeetings(id: string, date: string, input: AssignmentEdit & VersionedWrite): Promise<PatientMeetings> {
    return idempotentWrite(this.database, ['patient:meetings', id, date].join(':'), input, async (manager, changed) => {
      const patient = await findPatient(manager, id);
      checkVersion(patient.version, input.expectedVersion);
      requireActivePatient(patient);
      const current = (await patientMeetings(manager, id, date)).find((row) => row.meetingId === input.meetingId);
      const value = await resolveMeeting(manager, input, current);
      await addMeetingRevision(manager, patient, date, input.meetingId, value);
      changed(id);
      return { version: patient.version, meetings: await patientMeetings(manager, id, date) };
    });
  }

  async resolveMedication(
    manager: EntityManager, input: RegimenEdit, current?: RegimenMedication,
  ): Promise<RegimenMedication | null> {
    const { medicationId, value, regimenStartAt, windowTimingOverride } = input;
    await validateMedicationSource(manager, medicationId, Boolean(current) || value === null);
    if (value === null) {
      if (regimenStartAt !== undefined) badFields([{ field: 'regimenStartAt', message: 'Remove the regimen start when removing a medication.' }]);
      return null;
    }
    let rules = value ?? current?.rules;
    if (!rules) {
      const catalog = await this.medications.read(manager, medicationId);
      rules = {
        name: catalog.name, strengthForm: catalog.strengthForm, doseInstructions: catalog.doseInstructions,
        requiredCount: catalog.requiredCount, dailyMaximum: catalog.dailyMaximum, allowedWindows: catalog.allowedWindows,
        fixedTimes: catalog.fixedTimes, minIntervalMinutes: catalog.minIntervalMinutes,
        maxIntervalMinutes: catalog.maxIntervalMinutes, separations: catalog.separations,
      };
    }
    await checkSeparationTargets(manager, medicationId, rules.separations, current?.rules.separations ?? [], 'value.');
    const override = windowTimingOverride === undefined ? current?.rules.windowTimingOverride : windowTimingOverride;
    const storedRules: RegimenMedication['rules'] = { ...rules };
    delete storedRules.windowTimingPreference;
    if (override) storedRules.windowTimingOverride = override;
    else delete storedRules.windowTimingOverride;
    return {
      medicationId, rules: storedRules, regimenStartAt: regimenStartAt === undefined ? current?.regimenStartAt ?? null : regimenStartAt,
    };
  }
}
