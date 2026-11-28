import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import type { AssignedMeeting, MedicationInput, RegimenMedication } from '@medspread/contracts';
import type { EntityManager } from 'typeorm';
import type { AdministrationService } from '../administrations/administration.service';
import { MeetingEntity } from '../catalog/catalog.entities';
import type { MedicationsService } from '../catalog/medications.service';
import { DayMeetingEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { clinicSettings, ensurePatientDay, readScheduleDay } from '../days/days.service';
import { availableAccountUsername } from '../patients/patient-username';
import { PatientEntity } from '../patients/patient.entities';
import { addMeetingRevision, addRegimenRevision } from '../patients/patients.service';
import { CareRequestEntity, StaffMemberEntity } from '../requests/request.entities';
import { dayBounds, iso, localDateAt, minute, occurrences } from '../scheduling/schedule-time';
import { generateSchedule } from '../scheduling/scheduler';
import type { ClinicSettingsEntity } from '../settings/clinic-settings.entity';
import { MutationReceiptEntity } from './versioned-write';

export type DemoScenario = 'demo-clinic' | 'overnight-handoff';

const medicationRules: MedicationInput = {
  name: 'Demo practice tablet', strengthForm: 'Fictional training item', doseInstructions: 'Demo only',
  requiredCount: 2, dailyMaximum: 2, minIntervalMinutes: 180, maxIntervalMinutes: null,
  allowedWindows: [], fixedTimes: [], separations: [],
};
const demoWindow = { start: '06:00', end: '22:00' };

async function createPatient(
  manager: EntityManager, name: string, date: string,
  medication: RegimenMedication, meetings: AssignedMeeting[] = [],
) {
  const patient: PatientEntity = {
    id: randomUUID(), name, username: await availableAccountUsername(manager, name, 'patient'),
    archivedAt: null, version: 1, medicationWindow: demoWindow,
  };
  await manager.insert(PatientEntity, patient);
  await addRegimenRevision(manager, patient, date, medication.medicationId, medication);
  for (const meeting of meetings) await addMeetingRevision(manager, patient, date, meeting.meetingId, meeting);
  return patient;
}

async function createMeeting(manager: EntityManager, rules: AssignedMeeting['rules']): Promise<AssignedMeeting> {
  const meetingId = randomUUID();
  await manager.insert(MeetingEntity, { id: meetingId, ...rules, archivedAt: null });
  return { meetingId, rules };
}

async function approveDemoSchedule(manager: EntityManager, day: DayPlanEntity) {
  const schedule = await readScheduleDay(manager, day);
  const result = generateSchedule({ day: schedule, neighbors: [], actualAdministrations: [], now: null });
  if (result.status !== 'optimal' && result.status !== 'feasible') {
    throw new Error('The fictional demo schedule could not be generated.');
  }
  for (const { obligationId, scheduledAt } of result.assignments) {
    await manager.update(DoseObligationEntity, obligationId, { currentPlannedAt: scheduledAt, originalScheduledAt: scheduledAt });
  }
  day.version += 1;
  day.scheduleStatus = 'approved';
  await manager.update(DayPlanEntity, day.id, {
    version: day.version, scheduleStatus: day.scheduleStatus, scheduleFrom: day.scheduleFrom,
  });
  return result.assignments;
}

const at = (day: DayPlanEntity, time: string) => iso(occurrences(day, time, true)[0]!.epochMilliseconds);
const offsetDate = (date: string, days: number) => Temporal.PlainDate.from(date).add({ days }).toString();
const ignoreChange = () => undefined;

async function seedClinic(
  manager: EntityManager, clinic: ClinicSettingsEntity, date: string, now: number,
  medication: RegimenMedication, administration: AdministrationService, staffDisplayName: string,
) {
  const morning = await createMeeting(manager, { name: 'Demo morning check-in', startTime: '10:00', durationMinutes: 60 });
  const afternoon = await createMeeting(manager, { name: 'Demo afternoon group', startTime: '14:00', durationMinutes: 60 });
  const avery = await createPatient(manager, 'Demo Avery Reed', date, medication, [morning, afternoon]);
  const morgan = await createPatient(manager, 'Demo Morgan Ellis', date, medication, [afternoon]);
  const fixedMedication = { ...medication, rules: {
    ...medication.rules, requiredCount: 1, dailyMaximum: 1, fixedTimes: ['10:00'],
  } };
  const casey = await createPatient(manager, 'Demo Casey Brooks', date, fixedMedication, [morning]);

  const averyDay = await ensurePatientDay(manager, avery, date, clinic);
  const [first] = await approveDemoSchedule(manager, averyDay);
  const recorded = await administration.appendInTransaction(manager, first!.obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: averyDay.version, status: 'missed',
    staffDisplayName, reason: 'Demo entry awaiting confirmation.',
  }, ignoreChange);
  await administration.appendInTransaction(manager, first!.obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: recorded.ownerDayVersion, status: 'refused',
    staffDisplayName, reason: 'Demo correction after confirming the patient declined.',
  }, ignoreChange, recorded.event.id);

  const lateDay = await ensurePatientDay(manager, morgan, date, clinic);
  await approveDemoSchedule(manager, lateDay);

  const conflictDay = await ensurePatientDay(manager, casey, date, clinic);
  const group = await manager.findOneByOrFail(DayMeetingEntity, { dayId: conflictDay.id, meetingId: morning.meetingId });
  // Start with a feasible group time, then simulate moving it onto the fixed dose.
  await manager.update(DayMeetingEntity, group.id, { rules: { ...morning.rules, startTime: '09:00' } });
  await approveDemoSchedule(manager, conflictDay);
  await manager.update(DayMeetingEntity, group.id, { rules: morning.rules, overridden: true });
  await manager.update(DayPlanEntity, conflictDay.id, { version: conflictDay.version + 1, scheduleStatus: 'needs-review' });

  await manager.insert(CareRequestEntity, {
    id: randomUUID(), patientId: avery.id, status: 'sent', createdAt: iso(now),
    mealDate: offsetDate(date, 1), meal: 'Grilled Cheese', notes: 'Demo request for a replacement meal.',
  });
  const doctor = await manager.findOneByOrFail(StaffMemberEntity, { username: 'test.doctor' });
  await manager.insert(CareRequestEntity, {
    id: randomUUID(), patientId: morgan.id, recipientId: doctor.id, status: 'sent', createdAt: iso(now),
    message: 'I woke up at 11:30 AM and missed my morning dose time. Can you adjust today’s schedule?',
  });
  return [avery.id, morgan.id, casey.id];
}

async function seedOvernight(
  manager: EntityManager, clinic: ClinicSettingsEntity, today: string, now: number,
  medication: RegimenMedication, administration: AdministrationService, staffDisplayName: string,
) {
  const patient = await createPatient(manager, 'Demo Riley Chen', offsetDate(today, -1), medication);
  const owner = await ensurePatientDay(manager, patient, offsetDate(today, -1), clinic);
  const receiver = await ensurePatientDay(manager, patient, today, clinic);
  const [dose] = await approveDemoSchedule(manager, owner);
  await approveDemoSchedule(manager, receiver);
  const sameStaff = { staffDisplayName, idempotencyKey: randomUUID() };
  const delayed = await administration.appendInTransaction(manager, dose!.obligationId, {
    ...sameStaff, expectedVersion: owner.version, status: 'delayed', reason: 'Demo delay for overnight handoff.',
  }, ignoreChange, undefined, at(owner, '21:45'));

  const [midnight] = dayBounds(receiver);
  const givenAt = iso(Math.min(now, midnight + 15 * minute));
  const correctedAt = iso(midnight + Math.min(10 * minute, Math.floor((now - midnight) * 2 / 3)));
  const expectedReceivingDays = [{ date: today, version: receiver.version }];
  const given = await administration.appendInTransaction(manager, dose!.obligationId, {
    ...sameStaff, expectedVersion: delayed.ownerDayVersion, expectedReceivingDays, status: 'given', occurredAt: givenAt,
  }, ignoreChange, undefined, givenAt);
  await administration.appendInTransaction(manager, dose!.obligationId, {
    ...sameStaff, expectedVersion: given.ownerDayVersion, expectedReceivingDays, status: 'given', occurredAt: correctedAt,
    reason: 'Demo correction to the documented administration time.',
  }, ignoreChange, given.event.id, iso(now));
  return [patient.id];
}

export async function seedDemoScenario(
  manager: EntityManager, scenario: DemoScenario, medications: MedicationsService, administration: AdministrationService,
) {
  const clinic = await clinicSettings(manager);
  const now = Date.now();
  const date = localDateAt(now, clinic.timezone);
  const key = `debug:${scenario}:${date}`;
  if (await manager.existsBy(MutationReceiptEntity, { key })) return [];
  const staff = await manager.findOneByOrFail(StaffMemberEntity, { username: 'test.nurse' });
  const rules = scenario === 'demo-clinic' ? medicationRules : {
    ...medicationRules, name: 'Demo overnight tablet', requiredCount: 1, dailyMaximum: 1, fixedTimes: ['21:30'],
  };
  const { id: medicationId } = await medications.createInTransaction(manager, rules);
  const medication = { medicationId, rules, regimenStartAt: null };
  const seed = scenario === 'demo-clinic' ? seedClinic : seedOvernight;
  const patients = await seed(manager, clinic, date, now, medication, administration, staff.name);
  await manager.insert(MutationReceiptEntity, { key, request: JSON.stringify([scenario, date]), response: JSON.stringify(patients) });
  return patients;
}
