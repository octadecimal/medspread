import { randomUUID } from 'node:crypto';
import { ConflictException, Controller, Delete, HttpCode, Inject, Post } from '@nestjs/common';
import type { LocalWindow, MedicationInput, MeetingInput } from '@medspread/contracts';
import { DataSource, IsNull, LessThanOrEqual, type EntityManager } from 'typeorm';
import { DebugOnly } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { hashPatientPassword } from '../auth/patient-password';
import { AdministrationService } from '../administrations/administration.service';
import { MedicationEntity, MeetingEntity, meetingRules } from '../catalog/catalog.entities';
import { MedicationsService } from '../catalog/medications.service';
import { clinicSettings, ensurePatientDay } from '../days/days.service';
import { catalogMeetings } from '../events/event-occurrences';
import { myDayChanges } from '../days/my-day-changes';
import { availableAccountUsername } from '../patients/patient-username';
import { PatientEntity, PatientMeetingRevisionEntity } from '../patients/patient.entities';
import { addMeetingRevision, addRegimenRevision } from '../patients/patients.service';
import { localDateAt } from '../scheduling/schedule-time';
import { seedClinicSettings } from '../settings/clinic-settings.entity';
import { onConnection } from './connection-queue';
import { seedDemoScenario, type DemoScenario } from './demo-scenarios';
import { seedDevelopmentStaff } from './seed-development-staff';
import { MutationReceiptEntity } from './versioned-write';

const valiumWindows = [
  { start: '06:00', end: '08:00' }, { start: '11:00', end: '13:00' },
  { start: '16:00', end: '18:00' }, { start: '20:00', end: '22:00' },
];
const johnMedications: MedicationInput[] = [
  { name: 'Hydroxyzine', minIntervalMinutes: 240 },
  { name: 'Muscle Relaxer', minIntervalMinutes: 240 },
  { name: 'Valium', allowedWindows: valiumWindows, windowTimingPreference: 'prefer-start' as const },
  { name: 'Naltrexone', requiredCount: 1, dailyMaximum: 1, fixedTimes: ['21:00'] },
].map((medication) => ({
  strengthForm: '', doseInstructions: '', requiredCount: 0, dailyMaximum: 4,
  minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  ...medication,
}));
const fixtureMedications: MedicationInput[] = [
  { name: 'Mediprol', requiredCount: 2, dailyMaximum: 2,
    allowedWindows: [{ start: '08:00', end: '10:00' }, { start: '20:00', end: '22:00' }] },
  { name: 'Lucinipro', requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [{ start: '06:00', end: '08:00' }] },
].map((medication) => ({
  strengthForm: '', doseInstructions: '', minIntervalMinutes: null, maxIntervalMinutes: null, fixedTimes: [], separations: [],
  ...medication,
}));
const seedMedications = [...johnMedications, ...fixtureMedications];
const seedMeetings: MeetingInput[] = [
  { name: 'Morning Group 1', startTime: '09:00', durationMinutes: 60 },
  { name: 'Morning Group 2', startTime: '10:30', durationMinutes: 60 },
  { name: 'Afternoon Group 1', startTime: '13:00', durationMinutes: 60 },
  { name: 'Afternoon Group 2', startTime: '14:30', durationMinutes: 60 },
  { name: 'Evening Group', startTime: '19:00', durationMinutes: 60 },
].map((group): MeetingInput => ({ ...group, weekdays: [1, 2, 3, 4, 5] }));
const seedPatientKey = 'debug:seed-patient';
const dylanName = 'Dylan Heyes';
const standardSeedWindow = { start: '06:00', end: '22:00' };
const dylanWindow = { start: '06:00', end: '23:00' };
const dylanMedications = johnMedications.filter(({ name }) => ['Hydroxyzine', 'Muscle Relaxer', 'Naltrexone'].includes(name));
const austinMedications = seedMedications.filter(({ name }) => ['Hydroxyzine', 'Muscle Relaxer', 'Mediprol'].includes(name));
const robMedications = fixtureMedications.filter(({ name }) => name === 'Lucinipro');
const dylanMeetings: MeetingInput[] = [
  ...seedMeetings,
  { name: 'Breakfast', startTime: '07:00', durationMinutes: 30 },
  { name: 'Lunch', startTime: '12:00', durationMinutes: 30 },
  { name: 'Dinner', startTime: '16:30', durationMinutes: 30 },
];

@Controller('debug')
@DebugOnly()
export class DebugController {
  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MedicationsService) private readonly medications: MedicationsService,
    @Inject(AdministrationService) private readonly administration: AdministrationService,
  ) {}

  @Post('seed-medications')
  @HttpCode(204)
  seedCatalog() {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      await this.ensureMedications(manager);
    }));
  }

  @Post('seed-meetings')
  @HttpCode(204)
  seedMeetingCatalog() {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      await this.ensureMeetings(manager);
    }));
  }

  @Post('seed-staff')
  @HttpCode(204)
  seedStaff() {
    return onConnection(this.database, () => this.database.transaction(seedDevelopmentStaff));
  }

  @Post('seed-patient')
  @HttpCode(204)
  seedPatient() {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      const clinic = await clinicSettings(manager);
      const date = localDateAt(Date.now(), clinic.timezone);
      const receipt = await manager.findOneBy(MutationReceiptEntity, { key: seedPatientKey });
      let patient = receipt ? await manager.findOneByOrFail(PatientEntity, { id: JSON.parse(receipt.response) as string }) : null;
      if (receipt) {
        const [startDate] = JSON.parse(receipt.request) as string[];
        if (startDate && date < startDate) {
          throw new ConflictException(`The seeded regimen starts on ${startDate}, after today in the configured timezone.`);
        }
      }
      if (!patient) {
        const entries = await this.ensureMedications(manager, johnMedications);
        patient = {
          id: randomUUID(), name: 'John Doe', username: await availableAccountUsername(manager, 'John Doe', 'patient'),
          archivedAt: null, version: 1, medicationWindow: standardSeedWindow,
        };
        await manager.insert(PatientEntity, patient);
        for (const { id: medicationId, archivedAt, input } of entries) {
          if (archivedAt) throw new ConflictException(`${input.name} is archived. Add an active catalog entry to seed the patient.`);
          const rules = { ...input, requiredCount: input.dailyMaximum };
          delete rules.windowTimingPreference;
          if (input.name === 'Valium') {
            rules.requiredCount = 2;
            rules.allowedWindows = [valiumWindows[0]!, valiumWindows[3]!];
            // A two-hour window cannot fit two doses 150 minutes apart.
            rules.minIntervalMinutes = 150;
          }
          await addRegimenRevision(manager, patient, date, medicationId, { medicationId, rules, regimenStartAt: null });
        }
        await manager.insert(MutationReceiptEntity, { key: seedPatientKey, request: JSON.stringify([date]), response: JSON.stringify(patient.id) });
      }
      const meetingCatalog = await this.ensureMeetings(manager);
      const revisions = await manager.find(PatientMeetingRevisionEntity, {
        select: { meetingId: true }, where: { patientId: patient.id, effectiveDate: LessThanOrEqual(date) },
      });
      const revised = new Set(revisions.map(({ meetingId }) => meetingId));
      for (const meeting of meetingCatalog) {
        if (meeting.archivedAt || revised.has(meeting.id)) continue;
        await addMeetingRevision(manager, patient, date, meeting.id, {
          meetingId: meeting.id, rules: meetingRules(meeting),
        });
      }
      await ensurePatientDay(manager, patient, date, clinic);
      return patient.id;
    })).then((patientId) => { myDayChanges(this.database).next({ patientId }); });
  }

  @Post('seed-dylan-heyes')
  @HttpCode(204)
  async seedDylanHeyes() {
    const patientId = await onConnection(this.database, () => this.database.transaction(async (manager) => {
      if (await manager.existsBy(PatientEntity, { name: dylanName, archivedAt: IsNull() })) return;
      return this.seedFixturePatient(manager, 'debug:seed-dylan-heyes', {
        name: dylanName, medications: dylanMedications, medicationWindow: dylanWindow,
      });
    }));
    if (patientId) myDayChanges(this.database).next({ patientId });
  }

  @Post('seed-austin-rob-chad')
  @HttpCode(204)
  async seedAustinRobChad() {
    const patientIds = await onConnection(this.database, () => this.database.transaction(async (manager) => [
      await this.seedFixturePatient(manager, 'debug:seed-austin', {
        name: 'Austin', medications: austinMedications, backfillEvents: true, medicationWindow: standardSeedWindow, password: 'test',
      }),
      await this.seedFixturePatient(manager, 'debug:seed-rob', {
        name: 'Rob', medications: robMedications, backfillEvents: true, medicationWindow: standardSeedWindow, password: 'test',
      }),
      await this.seedFixturePatient(manager, 'debug:seed-chad', {
        name: 'Chad', medications: dylanMedications, medicationWindow: dylanWindow, password: 'test',
      }),
    ]));
    for (const patientId of patientIds) {
      if (patientId) myDayChanges(this.database).next({ patientId });
    }
  }

  private async seedFixturePatient(manager: EntityManager, key: string, {
    name, medications, medicationWindow, password, backfillEvents,
  }: { name: string; medications: MedicationInput[]; medicationWindow: LocalWindow; password?: string; backfillEvents?: boolean }) {
    const receipt = await manager.findOneBy(MutationReceiptEntity, { key });
    if (receipt) {
      const request = JSON.parse(receipt.request) as string[];
      if (!backfillEvents || request[1] === 'events-v1') return;
      const patient = await manager.findOneBy(PatientEntity, { id: JSON.parse(receipt.response) as string, archivedAt: IsNull() });
      if (!patient) return;
      const clinic = await clinicSettings(manager);
      const date = localDateAt(Date.now(), clinic.timezone);
      const added = await this.seedFixtureMeetings(manager, patient, date, true);
      await manager.update(MutationReceiptEntity, { key }, { request: JSON.stringify([request[0], 'events-v1']) });
      return added ? patient.id : undefined;
    }
    const clinic = await clinicSettings(manager);
    const date = localDateAt(Date.now(), clinic.timezone);
    const patient = {
      id: randomUUID(), name, username: await availableAccountUsername(manager, name, 'patient'),
      archivedAt: null, version: 1, medicationWindow,
    };
    await manager.insert(PatientEntity, { ...patient, passwordHash: password ? await hashPatientPassword(password) : null });
    for (const { id: medicationId, archivedAt, input } of await this.ensureMedications(manager, medications)) {
      if (archivedAt) throw new ConflictException(`${input.name} is archived. Add an active catalog entry to seed the patient.`);
      const rules = { ...input, requiredCount: input.dailyMaximum };
      await addRegimenRevision(manager, patient, date, medicationId, { medicationId, rules, regimenStartAt: null });
    }
    await this.seedFixtureMeetings(manager, patient, date);
    await ensurePatientDay(manager, patient, date, clinic);
    await manager.insert(MutationReceiptEntity, { key, request: JSON.stringify([date, 'events-v1']), response: JSON.stringify(patient.id) });
    return patient.id;
  }

  private async seedFixtureMeetings(
    manager: EntityManager, patient: PatientEntity, date: string, existing = false,
  ) {
    const revisions = await manager.findBy(PatientMeetingRevisionEntity, { patientId: patient.id });
    const revised = new Set(revisions.map(({ meetingId }) => meetingId));
    const catalog = await this.ensureMeetings(manager, dylanMeetings);
    let added = false;
    for (const rules of dylanMeetings) {
      const meeting = catalog.find(({ name, archivedAt }) => !archivedAt && name.trim().toLowerCase() === rules.name.toLowerCase());
      if (!meeting) {
        if (existing) continue;
        throw new ConflictException(`${rules.name} is archived. Add an active catalog entry to seed the patient.`);
      }
      if (revised.has(meeting.id)) continue;
      await addMeetingRevision(manager, patient, date, meeting.id, { meetingId: meeting.id, rules });
      added = true;
    }
    return added;
  }

  @Post('seed-demo-clinic')
  @HttpCode(204)
  seedDemoClinic() {
    return this.seedScenario('demo-clinic');
  }

  @Post('seed-overnight-handoff')
  @HttpCode(204)
  seedOvernightHandoff() {
    return this.seedScenario('overnight-handoff');
  }

  private async seedScenario(scenario: DemoScenario) {
    const patientIds = await onConnection(this.database, () => this.database.transaction((manager) =>
      seedDemoScenario(manager, scenario, this.medications, this.administration)));
    for (const patientId of patientIds) myDayChanges(this.database).next({ patientId });
  }

  @Delete('database')
  @HttpCode(204)
  dropDatabase() {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      // Keep schema and migrations, and restore the ledger's deletion guards before commit.
      const guards: { sql: string }[] = await manager.query(`
        SELECT sql FROM sqlite_master WHERE type = 'trigger'
        AND name IN ('administration_event_no_delete', 'administration_discrepancy_no_delete')
      `);
      await manager.query('DROP TRIGGER administration_event_no_delete');
      await manager.query('DROP TRIGGER administration_discrepancy_no_delete');
      await manager.query('PRAGMA defer_foreign_keys = ON');
      for (const { target } of this.database.entityMetadatas) await manager.deleteAll(target);
      await seedClinicSettings(manager);
      await seedDevelopmentStaff(manager);
      await this.auth.seedHostedAdmin(manager);
      for (const { sql } of guards) await manager.query(sql);
    })).then(() => { myDayChanges(this.database).next({ revoked: true }); });
  }

  private async ensureMedications(manager: EntityManager, inputs = seedMedications) {
    const rows = await manager.find(MedicationEntity, { order: { archivedAt: 'ASC', id: 'ASC' } });
    const entries = [];
    for (const input of inputs) {
      const entry = rows.find(({ name }) => name.trim().toLowerCase() === input.name.toLowerCase())
        ?? await this.medications.createInTransaction(manager, input);
      entries.push({ id: entry.id, archivedAt: entry.archivedAt, input });
    }
    return entries;
  }

  private async ensureMeetings(manager: EntityManager, inputs = seedMeetings) {
    const rows = await catalogMeetings(manager).getMany();
    const names = new Set(rows.map(({ name }) => name.trim().toLowerCase()));
    const missing = inputs.filter(({ name }) => !names.has(name.toLowerCase()))
      .map((input) => ({ id: randomUUID(), ...input, weekdays: input.weekdays ?? null, archivedAt: null }));
    if (missing.length) await manager.insert(MeetingEntity, missing);
    return [...rows, ...missing];
  }
}
