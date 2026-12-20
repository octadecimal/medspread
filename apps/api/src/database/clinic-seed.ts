import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { Temporal } from '@js-temporal/polyfill';
import type {
  AssignedMeeting, EventDefinition, EventOccurrence, GroupAttendanceStatus, LocalWindow,
  MedicationInput, MeetingInput, RegimenMedication, ReplacementMeal, RequestStatus, Weekday,
} from '@medspread/contracts';
import type { EntityManager } from 'typeorm';
import { appendScheduleActivity } from '../activity/schedule-activity';
import type { AdministrationService } from '../administrations/administration.service';
import { GroupAttendanceEntity } from '../attendance/group-attendance.entity';
import { sessionId as groupSessionId } from '../attendance/group-attendance.service';
import { hashPatientPassword } from '../auth/patient-password';
import { MedicationEntity, MeetingEntity, meetingRules } from '../catalog/catalog.entities';
import type { MedicationsService } from '../catalog/medications.service';
import { DayMeetingEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { clinicSettings, ensurePatientDay, readScheduleDay } from '../days/days.service';
import { ScheduledEventEntity, ScheduledEventExceptionEntity, ScheduledEventRevisionEntity } from '../events/event.entities';
import { catalogMeetings } from '../events/event-occurrences';
import { availableAccountUsername, usedAccountUsernames } from '../patients/patient-username';
import { PatientEntity } from '../patients/patient.entities';
import { addMeetingRevision, addRegimenRevision } from '../patients/patients.service';
import { CareRequestEntity, StaffMemberEntity, VisitationRequestEntity } from '../requests/request.entities';
import { dayBounds, iso, localDateAt, minute, occurrences } from '../scheduling/schedule-time';
import { generateSchedule } from '../scheduling/scheduler';
import type { ClinicSettingsEntity } from '../settings/clinic-settings.entity';
import { seedDevelopmentStaff } from './seed-development-staff';
import { MutationReceiptEntity, readReceipt } from './versioned-write';

const CLINIC_STAFF_KEY = 'debug:seed-clinic-staff';
const CLINIC_DATASET_KEY = 'debug:seed-clinic';
const DEMO_STAFF_USERNAME = 'demo';
const DEMO_PATIENT_USERNAME = 'demo.patient';
const DEMO_PASSWORD = 'demo';
const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5];
const WEEKEND: Weekday[] = [6, 7];

const STANDARD_WINDOW: LocalWindow = { start: '06:00', end: '22:00' };
const EXTENDED_WINDOW: LocalWindow = { start: '06:00', end: '23:00' };
const SHIFTED_WINDOW: LocalWindow = { start: '06:30', end: '22:30' };

export const CLINIC_STAFF: ReadonlyArray<{ name: string; jobTitle: string }> = [
  { name: 'Dr. Elena Morales', jobTitle: 'Doctor' },
  { name: 'Dr. David Okafor', jobTitle: 'Doctor' },
  { name: 'Hannah Cho', jobTitle: 'Nurse' },
  { name: 'Marcus Vance', jobTitle: 'Nurse' },
  { name: 'Priya Nair', jobTitle: 'Nurse' },
  { name: 'Devon Brooks', jobTitle: 'Tech' },
  { name: 'Tessa Gallagher', jobTitle: 'Tech' },
  { name: 'Claire Bennett', jobTitle: 'Therapist' },
  { name: 'Samuel Ortega', jobTitle: 'Therapist' },
  { name: 'Nadia Al-Mansoor', jobTitle: 'Case Manager' },
  { name: 'Jordan Alvarez', jobTitle: 'Case Manager' },
  { name: 'Rosa Delgado', jobTitle: 'Kitchen' },
];

type MedicationBlueprint = Omit<MedicationInput, 'separations'> & {
  separationNames?: ReadonlyArray<{ name: string; minimumMinutes: number }>;
};

const DIAZEPAM_WINDOWS: LocalWindow[] = [
  { start: '06:00', end: '08:00' },
  { start: '11:00', end: '13:00' },
  { start: '16:00', end: '18:00' },
  { start: '20:00', end: '22:00' },
];

const MEDICATION_BLUEPRINTS: ReadonlyArray<MedicationBlueprint> = [
  {
    name: 'Levothyroxine',
    strengthForm: '50 mcg oral tablet',
    doseInstructions: 'Take on an empty stomach at least 60 minutes before breakfast or minerals.',
    requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [{ start: '06:00', end: '07:30' }],
    windowTimingPreference: 'prefer-start',
    fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null,
  },
  {
    name: 'Sertraline',
    strengthForm: '100 mg oral tablet',
    doseInstructions: 'Take once daily in the morning with water.',
    requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [{ start: '07:30', end: '09:30' }],
    fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null,
  },
  {
    name: 'Bupropion XL',
    strengthForm: '150 mg extended-release tablet',
    doseInstructions: 'Swallow whole each morning; do not crush or chew.',
    requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [{ start: '07:30', end: '09:30' }],
    fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null,
  },
  {
    name: 'Lisinopril',
    strengthForm: '10 mg oral tablet',
    doseInstructions: 'Take once daily in the morning; check blood pressure if lightheaded.',
    requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [{ start: '07:30', end: '09:30' }],
    fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null,
  },
  {
    name: 'Metformin ER',
    strengthForm: '500 mg extended-release tablet',
    doseInstructions: 'Take with morning and evening meals to reduce stomach upset.',
    requiredCount: 2, dailyMaximum: 2,
    allowedWindows: [{ start: '07:00', end: '09:00' }, { start: '17:00', end: '19:00' }],
    fixedTimes: [], minIntervalMinutes: 480, maxIntervalMinutes: null,
  },
  {
    name: 'Gabapentin',
    strengthForm: '300 mg oral capsule',
    doseInstructions: 'Space doses evenly across the day; separate from magnesium supplements.',
    requiredCount: 3, dailyMaximum: 3,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: 240, maxIntervalMinutes: 420,
  },
  {
    name: 'Hydroxyzine',
    strengthForm: '25 mg oral tablet',
    doseInstructions: 'Space scheduled anxiety-support doses at least 4 hours apart.',
    requiredCount: 0, dailyMaximum: 4,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: 240, maxIntervalMinutes: null,
  },
  {
    name: 'Methocarbamol',
    strengthForm: '500 mg oral tablet',
    doseInstructions: 'Take with water for muscle tension; space doses at least 4 hours apart.',
    requiredCount: 0, dailyMaximum: 4,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: 240, maxIntervalMinutes: null,
  },
  {
    name: 'Diazepam',
    strengthForm: '5 mg oral tablet',
    doseInstructions: 'Taper protocol dose; administer near the start of each allowed window.',
    requiredCount: 0, dailyMaximum: 4,
    allowedWindows: DIAZEPAM_WINDOWS,
    windowTimingPreference: 'prefer-start',
    fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null,
  },
  {
    name: 'Acamprosate',
    strengthForm: '333 mg delayed-release tablet',
    doseInstructions: 'Take two tablets three times daily spaced across the waking window.',
    requiredCount: 3, dailyMaximum: 3,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: 240, maxIntervalMinutes: 420,
  },
  {
    name: 'Naltrexone',
    strengthForm: '50 mg oral tablet',
    doseInstructions: 'Take once nightly with water at 9:00 PM.',
    requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [], fixedTimes: ['21:00'], minIntervalMinutes: null, maxIntervalMinutes: null,
  },
  {
    name: 'Trazodone',
    strengthForm: '50 mg oral tablet',
    doseInstructions: 'Take at bedtime for sleep support.',
    requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [], fixedTimes: ['21:30'], minIntervalMinutes: null, maxIntervalMinutes: null,
  },
  {
    name: 'Magnesium Oxide',
    strengthForm: '400 mg oral tablet',
    doseInstructions: 'Take with water; separate by at least 2 hours from Levothyroxine and Gabapentin.',
    requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [{ start: '11:00', end: '19:00' }],
    fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null,
    separationNames: [
      { name: 'Levothyroxine', minimumMinutes: 120 },
      { name: 'Gabapentin', minimumMinutes: 120 },
    ],
  },
];

export const CLINIC_MEETING_TEMPLATES: ReadonlyArray<MeetingInput> = [
  { name: 'Breakfast', startTime: '07:00', durationMinutes: 30 },
  { name: 'Morning Check-In & Goals', startTime: '09:00', durationMinutes: 60, weekdays: WEEKDAYS },
  { name: 'CBT Coping Skills', startTime: '10:30', durationMinutes: 60, weekdays: WEEKDAYS },
  { name: 'Lunch', startTime: '12:00', durationMinutes: 30 },
  { name: 'Relapse Prevention Group', startTime: '13:30', durationMinutes: 60, weekdays: WEEKDAYS },
  { name: 'Mindfulness & Recovery', startTime: '15:00', durationMinutes: 60, weekdays: WEEKDAYS },
  { name: 'Dinner', startTime: '17:00', durationMinutes: 30 },
  { name: 'Evening Reflection Circle', startTime: '19:00', durationMinutes: 60, weekdays: WEEKDAYS },
  { name: 'Weekend Community Meeting', startTime: '10:00', durationMinutes: 60, weekdays: WEEKEND },
  { name: 'Family & Peer Support', startTime: '14:00', durationMinutes: 60, weekdays: WEEKEND },
];

const byKey = (name: string) => name.trim().toLowerCase();
const offsetDate = (date: string, days: number) => Temporal.PlainDate.from(date).add({ days }).toString();
const at = (day: DayPlanEntity, time: string) => iso(occurrences(day, time, true)[0]!.epochMilliseconds);
const ignoreChange = () => undefined;

type SeededMedication = { id: string; archivedAt: string | null; rules: MedicationInput };

export async function seedClinicStaff(manager: EntityManager) {
  await seedDevelopmentStaff(manager);
  const input = { idempotencyKey: CLINIC_STAFF_KEY };
  if (await readReceipt<null>(manager, CLINIC_STAFF_KEY, input) !== undefined) return;
  const existing = await manager.find(StaffMemberEntity);
  const byName = new Set(existing.map(({ name }) => byKey(name)));
  const used = await usedAccountUsernames(manager);
  if (!used.has(DEMO_STAFF_USERNAME) && !byName.has(byKey('Demo Staff'))) {
    await manager.insert(StaffMemberEntity, {
      id: randomUUID(),
      name: 'Demo Staff',
      username: DEMO_STAFF_USERNAME,
      jobTitle: 'Doctor',
      passwordHash: await hashPatientPassword(DEMO_PASSWORD),
    });
    used.add(DEMO_STAFF_USERNAME);
    byName.add(byKey('Demo Staff'));
  }
  for (const { name, jobTitle } of CLINIC_STAFF) {
    if (byName.has(byKey(name))) continue;
    const username = await availableAccountUsername(manager, name, 'staff');
    await manager.insert(StaffMemberEntity, { id: randomUUID(), name, username, jobTitle });
  }
  await manager.insert(MutationReceiptEntity, {
    key: CLINIC_STAFF_KEY, request: JSON.stringify([CLINIC_STAFF_KEY, input]), response: 'null',
  });
}

export async function seedClinicMedications(
  manager: EntityManager, medications: MedicationsService,
): Promise<Map<string, SeededMedication>> {
  const rows = await manager.find(MedicationEntity, { order: { archivedAt: 'ASC', id: 'ASC' } });
  const existingByName = new Map<string, MedicationEntity>();
  for (const row of rows) {
    const key = byKey(row.name);
    if (!existingByName.has(key)) existingByName.set(key, row);
  }
  const resolved = new Map<string, SeededMedication>();

  for (const blueprint of MEDICATION_BLUEPRINTS) {
    const { separationNames, ...base } = blueprint;
    const separations = (separationNames ?? []).flatMap(({ name, minimumMinutes }) => {
      const target = resolved.get(byKey(name));
      return target && !target.archivedAt ? [{ medicationId: target.id, minimumMinutes }] : [];
    });
    const input: MedicationInput = { ...base, separations };
    const existing = existingByName.get(byKey(blueprint.name));
    if (existing) {
      const stored = await medications.read(manager, existing.id);
      const { id, archivedAt, ...rules } = stored;
      resolved.set(byKey(blueprint.name), { id, archivedAt, rules });
    } else {
      const created = await medications.createInTransaction(manager, input);
      const { id, archivedAt, ...rules } = created;
      resolved.set(byKey(blueprint.name), { id, archivedAt, rules });
    }
  }
  return resolved;
}

export async function seedClinicMeetings(manager: EntityManager): Promise<Map<string, MeetingEntity>> {
  const rows = await catalogMeetings(manager).getMany();
  const byName = new Map<string, MeetingEntity>();
  for (const row of rows) {
    const key = byKey(row.name);
    if (!byName.has(key)) byName.set(key, row);
  }
  const missing = CLINIC_MEETING_TEMPLATES
    .filter(({ name }) => !byName.has(byKey(name)))
    .map((input): MeetingEntity => ({
      id: randomUUID(), name: input.name, startTime: input.startTime,
      durationMinutes: input.durationMinutes, weekdays: input.weekdays ?? null, archivedAt: null,
    }));
  if (missing.length) await manager.insert(MeetingEntity, missing);
  for (const row of missing) byName.set(byKey(row.name), row);
  return byName;
}

function requireActiveMed(map: Map<string, SeededMedication>, name: string): SeededMedication {
  const entry = map.get(byKey(name));
  if (!entry || entry.archivedAt) {
    throw new ConflictException(`${name} is archived. Restore or add an active catalog entry before seeding the clinic.`);
  }
  return entry;
}

function requireActiveMeeting(map: Map<string, MeetingEntity>, name: string): MeetingEntity {
  const entry = map.get(byKey(name));
  if (!entry || entry.archivedAt) {
    throw new ConflictException(`${name} is archived. Restore or add an active catalog entry before seeding the clinic.`);
  }
  return entry;
}

function regimenEntry(
  meds: Map<string, SeededMedication>,
  name: string,
  overrides: Partial<MedicationInput> = {},
): RegimenMedication {
  const entry = requireActiveMed(meds, name);
  const rules: RegimenMedication['rules'] = { ...entry.rules, ...overrides };
  delete rules.windowTimingPreference;
  return { medicationId: entry.id, rules, regimenStartAt: null };
}

function meetingEntry(
  meetings: Map<string, MeetingEntity>,
  name: string,
  // Omit weekdays to inherit the template, or pass undefined to clear the restriction.
  overrides: Partial<Omit<MeetingInput, 'weekdays'>> & { weekdays?: MeetingInput['weekdays'] } = {},
): AssignedMeeting {
  const entry = requireActiveMeeting(meetings, name);
  const { weekdays, ...values } = overrides;
  const rules = { ...meetingRules(entry), ...values };
  if (weekdays) rules.weekdays = weekdays;
  else if ('weekdays' in overrides) delete rules.weekdays;
  return { meetingId: entry.id, rules };
}

async function createSeedPatient(
  manager: EntityManager,
  name: string,
  effectiveDate: string,
  medicationWindow: LocalWindow,
  medications: RegimenMedication[],
  meetings: AssignedMeeting[],
  archivedAt: string | null = null,
  options?: { username?: string; password?: string },
) {
  const used = options?.username ? await usedAccountUsernames(manager) : null;
  const username = options?.username && !used!.has(options.username)
    ? options.username
    : await availableAccountUsername(manager, name, 'patient');
  const patient: PatientEntity = {
    id: randomUUID(),
    name,
    username,
    archivedAt,
    version: 1,
    medicationWindow,
  };
  await manager.insert(PatientEntity, {
    ...patient,
    passwordHash: options?.password ? await hashPatientPassword(options.password) : null,
  });
  for (const medication of medications) {
    await addRegimenRevision(manager, patient, effectiveDate, medication.medicationId, medication);
  }
  for (const meeting of meetings) {
    await addMeetingRevision(manager, patient, effectiveDate, meeting.meetingId, meeting);
  }
  return patient;
}

async function createCustomEvent(
  manager: EntityManager,
  definition: EventDefinition,
  exception?: { date: string; occurrence: EventOccurrence | null },
) {
  const id = randomUUID();
  const effectiveDate = definition.schedule.kind === 'once' ? definition.schedule.date : definition.schedule.startDate;
  await manager.insert(MeetingEntity, {
    id, name: definition.name, startTime: definition.startTime,
    durationMinutes: definition.durationMinutes, weekdays: null, archivedAt: null,
  });
  await manager.insert(ScheduledEventEntity, { id, version: exception ? 2 : 1 });
  await manager.insert(ScheduledEventRevisionEntity, { eventId: id, version: 1, effectiveDate, definition });
  if (exception) {
    await manager.insert(ScheduledEventExceptionEntity, {
      eventId: id, date: exception.date, version: 2, occurrence: exception.occurrence,
    });
  }
  return id;
}

async function approveSchedule(manager: EntityManager, day: DayPlanEntity) {
  const schedule = await readScheduleDay(manager, day);
  const result = generateSchedule({ day: schedule, neighbors: [], actualAdministrations: [], now: null });
  if (result.status !== 'optimal' && result.status !== 'feasible') {
    throw new Error(`Could not generate clinic seed schedule for day ${day.date} (${result.status}).`);
  }
  for (const { obligationId, scheduledAt } of result.assignments) {
    await manager.update(DoseObligationEntity, obligationId, {
      currentPlannedAt: scheduledAt, originalScheduledAt: scheduledAt,
    });
  }
  day.version += 1;
  day.scheduleStatus = 'approved';
  await manager.update(DayPlanEntity, day.id, {
    version: day.version, scheduleStatus: day.scheduleStatus, scheduleFrom: day.scheduleFrom,
  });
  await appendScheduleActivity(manager, day, 'schedule-applied');
  return result.assignments;
}

async function restoreApproved(manager: EntityManager, day: DayPlanEntity) {
  const latest = await manager.findOneByOrFail(DayPlanEntity, { id: day.id });
  day.version = latest.version;
  day.scheduleStatus = 'approved';
  await manager.update(DayPlanEntity, day.id, { scheduleStatus: 'approved' });
}

async function recordGivenIfElapsed(
  manager: EntityManager,
  administration: AdministrationService,
  day: DayPlanEntity,
  obligationId: string,
  scheduledAt: string,
  staffDisplayName: string,
  now: number,
  reason = '',
) {
  if (Date.parse(scheduledAt) > now) return false;
  const result = await administration.appendInTransaction(manager, obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: day.version,
    status: 'given', occurredAt: scheduledAt, staffDisplayName, reason,
  }, ignoreChange, undefined, scheduledAt);
  day.version = result.ownerDayVersion;
  return true;
}

async function recordPastDayAllGiven(
  manager: EntityManager,
  administration: AdministrationService,
  day: DayPlanEntity,
  assignments: { obligationId: string; scheduledAt: string }[],
  staffDisplayName: string,
  now: number,
) {
  for (const { obligationId, scheduledAt } of assignments) {
    await recordGivenIfElapsed(manager, administration, day, obligationId, scheduledAt, staffDisplayName, now);
  }
  await restoreApproved(manager, day);
}

async function insertAttendance(
  manager: EntityManager,
  day: DayPlanEntity,
  meetingName: string,
  status: GroupAttendanceStatus,
) {
  const rows = await manager.findBy(DayMeetingEntity, { dayId: day.id });
  const match = rows.find((row) => row.rules && byKey(row.rules.name) === byKey(meetingName));
  if (!match?.rules) return;
  const sid = groupSessionId(match.meetingId, day, match.rules);
  await manager.save(GroupAttendanceEntity, {
    assignmentId: match.id,
    sessionId: sid,
    date: day.date,
    timezone: day.timezone,
    startTime: match.rules.startTime,
    durationMinutes: match.rules.durationMinutes,
    status,
    version: 1,
  });
}

async function insertVisitationBatch(
  manager: EntityManager,
  patientId: string,
  createdAt: string,
  visitors: ReadonlyArray<{ visitorName: string; relation: string; over18: boolean; status: 'sent' | 'approved' | 'rejected' }>,
) {
  const parentId = randomUUID();
  await manager.insert(VisitationRequestEntity, { id: parentId, patientId, createdAt });
  await manager.insert(CareRequestEntity, visitors.map((visitor, position) => ({
    id: visitors.length === 1 ? parentId : randomUUID(),
    patientId,
    createdAt,
    status: visitor.status,
    visitorName: visitor.visitorName,
    relation: visitor.relation,
    over18: visitor.over18,
    parentId,
    position,
  })));
}

function nextWeekdayDate(fromDate: string, weekday: Weekday): string {
  let cursor = Temporal.PlainDate.from(fromDate).add({ days: 1 });
  while (cursor.dayOfWeek !== weekday) cursor = cursor.add({ days: 1 });
  return cursor.toString();
}

export async function seedClinicDataset(
  manager: EntityManager,
  medications: MedicationsService,
  administration: AdministrationService,
): Promise<string[]> {
  if (await manager.existsBy(MutationReceiptEntity, { key: CLINIC_DATASET_KEY })) return [];

  await seedClinicStaff(manager);
  const medCatalog = await seedClinicMedications(manager, medications);
  const meetingCatalog = await seedClinicMeetings(manager);
  const clinic: ClinicSettingsEntity = await clinicSettings(manager);
  const now = Date.now();
  const today = localDateAt(now, clinic.timezone);
  const yesterday = offsetDate(today, -1);
  const tomorrow = offsetDate(today, 1);

  const staffRows = await manager.find(StaffMemberEntity);
  const pickStaff = (name: string, fallbackTitle: string) =>
    staffRows.find((s) => byKey(s.name) === byKey(name))
    ?? staffRows.find((s) => byKey(s.jobTitle) === byKey(fallbackTitle))
    ?? staffRows[0]!;

  const demoStaff = staffRows.find((s) => s.username === DEMO_STAFF_USERNAME) ?? pickStaff('Demo Staff', 'Doctor');
  const drMorales = pickStaff('Dr. Elena Morales', 'Doctor');
  const nurseCho = pickStaff('Hannah Cho', 'Nurse');
  const nurseVance = pickStaff('Marcus Vance', 'Nurse');
  const nurseNair = pickStaff('Priya Nair', 'Nurse');
  const techBrooks = pickStaff('Devon Brooks', 'Tech');
  const therapistBennett = pickStaff('Claire Bennett', 'Therapist');
  const cmAlMansoor = pickStaff('Nadia Al-Mansoor', 'Case Manager');
  const cmAlvarez = pickStaff('Jordan Alvarez', 'Case Manager');

  const standardEvents = CLINIC_MEETING_TEMPLATES.map(({ name }) => meetingEntry(meetingCatalog, name));

  // 0. Demo Patient (demo.patient / demo) — full showcase profile with multi-day schedule, separations, custom event, attendance & active requests
  const demoPatient = await createSeedPatient(manager, 'Demo Patient', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Levothyroxine'),
    regimenEntry(medCatalog, 'Sertraline'),
    regimenEntry(medCatalog, 'Gabapentin'),
    regimenEntry(medCatalog, 'Magnesium Oxide'),
    regimenEntry(medCatalog, 'Naltrexone'),
  ], standardEvents, null, { username: DEMO_PATIENT_USERNAME, password: DEMO_PASSWORD });

  // 1. Elena Alvarez — Diazepam taper, Sertraline, Naltrexone; today's dose correction + open meal request
  const elena = await createSeedPatient(manager, 'Elena Alvarez', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Diazepam', {
      requiredCount: 2,
      allowedWindows: [DIAZEPAM_WINDOWS[0]!, DIAZEPAM_WINDOWS[3]!],
      minIntervalMinutes: 150,
    }),
    regimenEntry(medCatalog, 'Sertraline'),
    regimenEntry(medCatalog, 'Naltrexone'),
  ], standardEvents);

  // 2. Marcus Chen — Overnight handoff crossover (yesterday 21:30 Trazodone delayed -> given after midnight -> corrected)
  const marcus = await createSeedPatient(manager, 'Marcus Chen', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Trazodone'),
    regimenEntry(medCatalog, 'Bupropion XL'),
    regimenEntry(medCatalog, 'Hydroxyzine', { requiredCount: 2 }),
  ], standardEvents);

  // 3. Hannah Brooks — Schedule conflict (needs-review: daily morning group moved onto fixed 10:00 Naltrexone)
  const hannahEvents = [
    meetingEntry(meetingCatalog, 'Breakfast'),
    meetingEntry(meetingCatalog, 'Morning Check-In & Goals', { weekdays: undefined }),
    meetingEntry(meetingCatalog, 'Lunch'),
    meetingEntry(meetingCatalog, 'Relapse Prevention Group'),
    meetingEntry(meetingCatalog, 'Mindfulness & Recovery'),
    meetingEntry(meetingCatalog, 'Dinner'),
    meetingEntry(meetingCatalog, 'Evening Reflection Circle'),
    meetingEntry(meetingCatalog, 'Family & Peer Support'),
  ];
  const hannah = await createSeedPatient(manager, 'Hannah Brooks', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Naltrexone', { fixedTimes: ['10:00'], doseInstructions: 'Morning supervised protocol dose at 10:00 AM.' }),
    regimenEntry(medCatalog, 'Sertraline'),
  ], hannahEvents);

  // 4. Devon Ramirez — Late wake candidate (11:30 AM resume + movable daily 14:00 afternoon group)
  const devonEvents = [
    meetingEntry(meetingCatalog, 'Breakfast'),
    meetingEntry(meetingCatalog, 'Lunch'),
    meetingEntry(meetingCatalog, 'Relapse Prevention Group', { startTime: '14:00', durationMinutes: 60, weekdays: undefined }),
    meetingEntry(meetingCatalog, 'Dinner'),
    meetingEntry(meetingCatalog, 'Evening Reflection Circle'),
  ];
  const devon = await createSeedPatient(manager, 'Devon Ramirez', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Acamprosate'),
    regimenEntry(medCatalog, 'Hydroxyzine', { requiredCount: 2 }),
  ], devonEvents);

  // 5. Maya Patel — Pairwise separation rules (Levothyroxine + Gabapentin + Magnesium Oxide) + 1:1 custom therapy today
  const maya = await createSeedPatient(manager, 'Maya Patel', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Levothyroxine'),
    regimenEntry(medCatalog, 'Gabapentin'),
    regimenEntry(medCatalog, 'Magnesium Oxide'),
  ], standardEvents);

  // 6. Noah Lindqvist — Extended evening window (06:00–23:00), pinned dose, tomorrow discharge conference
  const noah = await createSeedPatient(manager, 'Noah Lindqvist', yesterday, EXTENDED_WINDOW, [
    regimenEntry(medCatalog, 'Hydroxyzine', { requiredCount: 3 }),
    regimenEntry(medCatalog, 'Methocarbamol', { requiredCount: 3 }),
    regimenEntry(medCatalog, 'Naltrexone'),
  ], standardEvents);

  // 7. Sofia Kowalski — Metformin ER + Sertraline + Lisinopril; delayed morning dose + in-progress meal request
  const sofia = await createSeedPatient(manager, 'Sofia Kowalski', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Metformin ER'),
    regimenEntry(medCatalog, 'Sertraline'),
    regimenEntry(medCatalog, 'Lisinopril'),
  ], standardEvents);

  // 8. Caleb Washington — New intake with draft schedule awaiting initial generation
  const caleb = await createSeedPatient(manager, 'Caleb Washington', today, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Bupropion XL'),
    regimenEntry(medCatalog, 'Hydroxyzine', { requiredCount: 4 }),
    regimenEntry(medCatalog, 'Trazodone'),
  ], standardEvents);

  // 9. Grace Osei — Approved schedule with pending baseline refresh (Trazodone added after day creation)
  const grace = await createSeedPatient(manager, 'Grace Osei', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Sertraline'),
    regimenEntry(medCatalog, 'Gabapentin'),
  ], standardEvents);

  // 10. Owen Gallagher — Full 3-day approved schedule (yesterday, today, tomorrow)
  const owen = await createSeedPatient(manager, 'Owen Gallagher', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Acamprosate'),
    regimenEntry(medCatalog, 'Lisinopril'),
    regimenEntry(medCatalog, 'Naltrexone'),
  ], standardEvents);

  // 11. Priya Subramanian — Shifted window (06:30–22:30) with missed morning dose
  const priya = await createSeedPatient(manager, 'Priya Subramanian', yesterday, SHIFTED_WINDOW, [
    regimenEntry(medCatalog, 'Methocarbamol', { requiredCount: 3 }),
    regimenEntry(medCatalog, 'Sertraline'),
    regimenEntry(medCatalog, 'Trazodone'),
  ], standardEvents);

  // 12. Lucas Morales — Steady metabolic/thyroid regimen
  const lucas = await createSeedPatient(manager, 'Lucas Morales', yesterday, STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Levothyroxine'),
    regimenEntry(medCatalog, 'Metformin ER'),
  ], standardEvents);

  // 13. Avery Kim — Archived / discharged resident
  const avery = await createSeedPatient(manager, 'Avery Kim', offsetDate(today, -7), STANDARD_WINDOW, [
    regimenEntry(medCatalog, 'Sertraline'),
  ], standardEvents, iso(now - 24 * 60 * minute));

  // Custom scheduled events (clinic-wide weekly with exception, clinic-wide monthly, and patient-specific one-offs)
  const nextWednesday = nextWeekdayDate(today, 3);
  await createCustomEvent(manager, {
    name: 'All-House Community Town Hall',
    startTime: '18:00',
    durationMinutes: 45,
    audience: { kind: 'clinic' },
    schedule: { kind: 'weekly', startDate: offsetDate(today, -7), weekdays: [3] },
  }, {
    date: nextWednesday,
    occurrence: {
      name: 'All-House Community Town Hall',
      startTime: '18:15',
      durationMinutes: 45,
      audience: { kind: 'clinic' },
    },
  });

  await createCustomEvent(manager, {
    name: 'Monthly Wellness & Nutrition Workshop',
    startTime: '16:00',
    durationMinutes: 45,
    audience: { kind: 'clinic' },
    schedule: { kind: 'monthly', startDate: offsetDate(today, 2) },
  });

  await createCustomEvent(manager, {
    name: 'Individual Therapy — Claire Bennett',
    startTime: '11:30',
    durationMinutes: 30,
    audience: { kind: 'patients', patientIds: [maya.id] },
    schedule: { kind: 'once', date: today },
  });

  await createCustomEvent(manager, {
    name: 'Discharge Planning Conference',
    startTime: '10:00',
    durationMinutes: 45,
    audience: { kind: 'patients', patientIds: [noah.id] },
    schedule: { kind: 'once', date: tomorrow },
  });

  await createCustomEvent(manager, {
    name: 'Check-In with Care Coordinator',
    startTime: '16:00',
    durationMinutes: 30,
    audience: { kind: 'patients', patientIds: [demoPatient.id] },
    schedule: { kind: 'once', date: today },
  });

  // --- Day Plans, Schedules & Dose Administrations ---

  // Demo Patient: yesterday (all given) + today (approved, morning Levothyroxine & Sertraline given if elapsed) + tomorrow (approved)
  const demoYesterday = await ensurePatientDay(manager, demoPatient, yesterday, clinic);
  await recordPastDayAllGiven(manager, administration, demoYesterday, await approveSchedule(manager, demoYesterday), nurseCho.name, now);
  const demoToday = await ensurePatientDay(manager, demoPatient, today, clinic);
  const demoTodaySlots = await approveSchedule(manager, demoToday);
  const levoId = requireActiveMed(medCatalog, 'Levothyroxine').id;
  const sertralineId = requireActiveMed(medCatalog, 'Sertraline').id;
  for (const slot of demoTodaySlots.filter((s) => s.medicationId === levoId || s.medicationId === sertralineId)) {
    await recordGivenIfElapsed(manager, administration, demoToday, slot.obligationId, slot.scheduledAt, nurseCho.name, now,
      slot.medicationId === levoId ? 'Taken on an empty stomach before breakfast.' : 'Taken with water after breakfast.');
  }
  await restoreApproved(manager, demoToday);
  const demoTomorrow = await ensurePatientDay(manager, demoPatient, tomorrow, clinic);
  await approveSchedule(manager, demoTomorrow);

  // Elena Alvarez: yesterday (all given) + today (1st Diazepam missed -> corrected to refused; Sertraline given if elapsed)
  const elenaYesterday = await ensurePatientDay(manager, elena, yesterday, clinic);
  const elenaPrevSlots = await approveSchedule(manager, elenaYesterday);
  await recordPastDayAllGiven(manager, administration, elenaYesterday, elenaPrevSlots, nurseCho.name, now);

  const elenaToday = await ensurePatientDay(manager, elena, today, clinic);
  const elenaSlots = await approveSchedule(manager, elenaToday);
  const diazepamId = requireActiveMed(medCatalog, 'Diazepam').id;
  const elenaFirstDiazepam = elenaSlots
    .filter((s) => s.medicationId === diazepamId)
    .toSorted((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0]!;
  const elenaMissed = await administration.appendInTransaction(manager, elenaFirstDiazepam.obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: elenaToday.version, status: 'missed',
    staffDisplayName: nurseCho.name, reason: 'Resident unavailable during morning taper round.',
  }, ignoreChange);
  const elenaRefused = await administration.appendInTransaction(manager, elenaFirstDiazepam.obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: elenaMissed.ownerDayVersion, status: 'refused',
    staffDisplayName: nurseCho.name, reason: 'Corrected after confirming resident declined morning taper dose.',
  }, ignoreChange, elenaMissed.event.id);
  elenaToday.version = elenaRefused.ownerDayVersion;
  const elenaSertraline = elenaSlots.find((s) => s.medicationId === sertralineId);
  if (elenaSertraline) {
    await recordGivenIfElapsed(manager, administration, elenaToday, elenaSertraline.obligationId,
      elenaSertraline.scheduledAt, nurseCho.name, now, 'Taken with water after breakfast.');
  }
  await restoreApproved(manager, elenaToday);

  // Marcus Chen: yesterday + today with overnight handoff on yesterday's 21:30 Trazodone
  const marcusYesterday = await ensurePatientDay(manager, marcus, yesterday, clinic);
  const marcusToday = await ensurePatientDay(manager, marcus, today, clinic);
  const marcusPrevSlots = await approveSchedule(manager, marcusYesterday);
  const marcusTodaySlots = await approveSchedule(manager, marcusToday);
  const trazodoneId = requireActiveMed(medCatalog, 'Trazodone').id;
  const bupropionId = requireActiveMed(medCatalog, 'Bupropion XL').id;
  for (const slot of marcusPrevSlots) {
    if (slot.medicationId === trazodoneId) continue;
    await recordGivenIfElapsed(manager, administration, marcusYesterday, slot.obligationId, slot.scheduledAt, nurseVance.name, now);
  }
  const marcusOvernightDose = marcusPrevSlots.find((s) => s.medicationId === trazodoneId)!;
  const delayed = await administration.appendInTransaction(manager, marcusOvernightDose.obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: marcusYesterday.version, status: 'delayed',
    staffDisplayName: nurseVance.name, reason: 'Resident on late family call; holding bedtime dose.',
  }, ignoreChange, undefined, at(marcusYesterday, '21:45'));
  const [midnight] = dayBounds(marcusToday);
  const givenAt = iso(Math.min(now, midnight + 15 * minute));
  const correctedAt = iso(midnight + Math.min(10 * minute, Math.floor((now - midnight) * 2 / 3)));
  const expectedReceivingDays = [{ date: today, version: marcusToday.version }];
  const overnightGiven = await administration.appendInTransaction(manager, marcusOvernightDose.obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: delayed.ownerDayVersion, expectedReceivingDays,
    status: 'given', occurredAt: givenAt, staffDisplayName: nurseVance.name, reason: 'Administered during overnight check.',
  }, ignoreChange, undefined, givenAt);
  await administration.appendInTransaction(manager, marcusOvernightDose.obligationId, {
    idempotencyKey: randomUUID(), expectedVersion: overnightGiven.ownerDayVersion, expectedReceivingDays,
    status: 'given', occurredAt: correctedAt, staffDisplayName: nurseVance.name,
    reason: 'Corrected timestamp to match overnight med-cart log.',
  }, ignoreChange, overnightGiven.event.id, iso(now));
  await restoreApproved(manager, marcusYesterday);
  const marcusMorning = marcusTodaySlots.find((s) => s.medicationId === bupropionId);
  if (marcusMorning) {
    await recordGivenIfElapsed(manager, administration, marcusToday, marcusMorning.obligationId,
      marcusMorning.scheduledAt, nurseCho.name, now, 'Taken with breakfast.');
  }
  await restoreApproved(manager, marcusToday);

  // Hannah Brooks: schedule conflict (needs-review)
  const hannahToday = await ensurePatientDay(manager, hannah, today, clinic);
  const morningCheckInId = requireActiveMeeting(meetingCatalog, 'Morning Check-In & Goals').id;
  const hannahCheckIn = await manager.findOneByOrFail(DayMeetingEntity, {
    dayId: hannahToday.id, meetingId: morningCheckInId,
  });
  await manager.update(DayMeetingEntity, hannahCheckIn.id, {
    rules: { name: 'Morning Check-In & Goals', startTime: '08:30', durationMinutes: 60 },
  });
  const hannahSchedule = await readScheduleDay(manager, hannahToday);
  const hannahResult = generateSchedule({ day: hannahSchedule, neighbors: [], actualAdministrations: [], now: null });
  if (hannahResult.status === 'optimal' || hannahResult.status === 'feasible') {
    for (const { obligationId, scheduledAt } of hannahResult.assignments) {
      await manager.update(DoseObligationEntity, obligationId, {
        currentPlannedAt: scheduledAt, originalScheduledAt: scheduledAt,
      });
    }
    hannahToday.version += 1;
    await appendScheduleActivity(manager, hannahToday, 'schedule-applied');
  }
  await manager.update(DayMeetingEntity, hannahCheckIn.id, {
    rules: { name: 'Morning Check-In & Goals', startTime: '10:00', durationMinutes: 60 },
    overridden: true,
  });
  await manager.update(DayPlanEntity, hannahToday.id, {
    version: hannahToday.version + 1, scheduleStatus: 'needs-review',
  });

  // Devon Ramirez: approved today, all doses pending (ready for 11:30 AM late wake adjustment)
  const devonToday = await ensurePatientDay(manager, devon, today, clinic);
  await approveSchedule(manager, devonToday);

  // Maya Patel: yesterday (all given) + today (approved, Levothyroxine given if elapsed)
  const mayaYesterday = await ensurePatientDay(manager, maya, yesterday, clinic);
  await recordPastDayAllGiven(manager, administration, mayaYesterday, await approveSchedule(manager, mayaYesterday), nurseNair.name, now);
  const mayaToday = await ensurePatientDay(manager, maya, today, clinic);
  const mayaSlots = await approveSchedule(manager, mayaToday);
  const mayaLevo = mayaSlots.find((s) => s.medicationId === levoId);
  if (mayaLevo) {
    await recordGivenIfElapsed(manager, administration, mayaToday, mayaLevo.obligationId,
      mayaLevo.scheduledAt, nurseNair.name, now, 'Taken on empty stomach before breakfast.');
  }
  await restoreApproved(manager, mayaToday);

  // Noah Lindqvist: yesterday (all given) + today (1st dose given, afternoon dose pinned) + tomorrow (approved)
  const noahYesterday = await ensurePatientDay(manager, noah, yesterday, clinic);
  await recordPastDayAllGiven(manager, administration, noahYesterday, await approveSchedule(manager, noahYesterday), nurseCho.name, now);
  const noahToday = await ensurePatientDay(manager, noah, today, clinic);
  const noahSlots = await approveSchedule(manager, noahToday);
  const sortedNoahSlots = noahSlots.toSorted((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  if (sortedNoahSlots[0]) {
    await recordGivenIfElapsed(manager, administration, noahToday, sortedNoahSlots[0].obligationId,
      sortedNoahSlots[0].scheduledAt, nurseCho.name, now);
  }
  const pinnedSlot = sortedNoahSlots.find((s) => s.localTime >= '14:00' && s.localTime <= '18:30');
  if (pinnedSlot) {
    await manager.update(DoseObligationEntity, pinnedSlot.obligationId, { pinnedAt: pinnedSlot.scheduledAt });
    await appendScheduleActivity(manager, noahToday, 'dose-pinned', pinnedSlot.obligationId);
  }
  await restoreApproved(manager, noahToday);
  const noahTomorrow = await ensurePatientDay(manager, noah, tomorrow, clinic);
  await approveSchedule(manager, noahTomorrow);

  // Sofia Kowalski: yesterday (all given) + today (Sertraline/Lisinopril given if elapsed; morning Metformin delayed)
  const sofiaYesterday = await ensurePatientDay(manager, sofia, yesterday, clinic);
  await recordPastDayAllGiven(manager, administration, sofiaYesterday, await approveSchedule(manager, sofiaYesterday), nurseNair.name, now);
  const sofiaToday = await ensurePatientDay(manager, sofia, today, clinic);
  const sofiaSlots = await approveSchedule(manager, sofiaToday);
  const metforminId = requireActiveMed(medCatalog, 'Metformin ER').id;
  for (const slot of sofiaSlots.filter((s) => s.medicationId !== metforminId)) {
    await recordGivenIfElapsed(manager, administration, sofiaToday, slot.obligationId, slot.scheduledAt, nurseNair.name, now);
  }
  const morningMetformin = sofiaSlots
    .filter((s) => s.medicationId === metforminId)
    .toSorted((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
  if (morningMetformin) {
    const delayedMet = await administration.appendInTransaction(manager, morningMetformin.obligationId, {
      idempotencyKey: randomUUID(), expectedVersion: sofiaToday.version, status: 'delayed',
      staffDisplayName: nurseNair.name, reason: 'Waiting for late breakfast tray before taking with food.',
    }, ignoreChange);
    sofiaToday.version = delayedMet.ownerDayVersion;
  }
  await restoreApproved(manager, sofiaToday);

  // Caleb Washington: draft today (unscheduled intake)
  await ensurePatientDay(manager, caleb, today, clinic);

  // Grace Osei: approved today, then Trazodone added to ongoing regimen -> needsRefresh: true
  const graceToday = await ensurePatientDay(manager, grace, today, clinic);
  const graceSlots = await approveSchedule(manager, graceToday);
  const graceMorning = graceSlots.find((s) => s.medicationId === sertralineId);
  if (graceMorning) {
    await recordGivenIfElapsed(manager, administration, graceToday, graceMorning.obligationId,
      graceMorning.scheduledAt, nurseCho.name, now);
  }
  await restoreApproved(manager, graceToday);
  await addRegimenRevision(manager, grace, today, trazodoneId, regimenEntry(medCatalog, 'Trazodone'));

  // Owen Gallagher: yesterday (all given) + today (approved, morning doses given) + tomorrow (approved)
  const owenYesterday = await ensurePatientDay(manager, owen, yesterday, clinic);
  await recordPastDayAllGiven(manager, administration, owenYesterday, await approveSchedule(manager, owenYesterday), nurseVance.name, now);
  const owenToday = await ensurePatientDay(manager, owen, today, clinic);
  const owenSlots = await approveSchedule(manager, owenToday);
  const lisinoprilId = requireActiveMed(medCatalog, 'Lisinopril').id;
  const owenLisinopril = owenSlots.find((s) => s.medicationId === lisinoprilId);
  if (owenLisinopril) {
    await recordGivenIfElapsed(manager, administration, owenToday, owenLisinopril.obligationId,
      owenLisinopril.scheduledAt, nurseVance.name, now, 'BP 122/78 prior to dose.');
  }
  await restoreApproved(manager, owenToday);
  const owenTomorrow = await ensurePatientDay(manager, owen, tomorrow, clinic);
  await approveSchedule(manager, owenTomorrow);

  // Priya Subramanian: today approved; Sertraline given if elapsed; 1st Methocarbamol missed
  const priyaToday = await ensurePatientDay(manager, priya, today, clinic);
  const priyaSlots = await approveSchedule(manager, priyaToday);
  const methocarbamolId = requireActiveMed(medCatalog, 'Methocarbamol').id;
  const priyaSertraline = priyaSlots.find((s) => s.medicationId === sertralineId);
  if (priyaSertraline) {
    await recordGivenIfElapsed(manager, administration, priyaToday, priyaSertraline.obligationId,
      priyaSertraline.scheduledAt, nurseNair.name, now);
  }
  const priyaFirstMetho = priyaSlots
    .filter((s) => s.medicationId === methocarbamolId)
    .toSorted((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
  if (priyaFirstMetho) {
    const missed = await administration.appendInTransaction(manager, priyaFirstMetho.obligationId, {
      idempotencyKey: randomUUID(), expectedVersion: priyaToday.version, status: 'missed',
      staffDisplayName: nurseNair.name, reason: 'Resident stepped out for approved legal call during round.',
    }, ignoreChange);
    priyaToday.version = missed.ownerDayVersion;
  }
  await restoreApproved(manager, priyaToday);

  // Lucas Morales: yesterday (all given) + today (approved, morning doses given)
  const lucasYesterday = await ensurePatientDay(manager, lucas, yesterday, clinic);
  await recordPastDayAllGiven(manager, administration, lucasYesterday, await approveSchedule(manager, lucasYesterday), nurseCho.name, now);
  const lucasToday = await ensurePatientDay(manager, lucas, today, clinic);
  const lucasSlots = await approveSchedule(manager, lucasToday);
  for (const slot of lucasSlots.filter((s) => s.localTime <= '09:00')) {
    await recordGivenIfElapsed(manager, administration, lucasToday, slot.obligationId, slot.scheduledAt, nurseCho.name, now);
  }
  await restoreApproved(manager, lucasToday);

  // --- Group Attendance (yesterday & today's morning sessions) ---
  const yesterdayAttendance: ReadonlyArray<[DayPlanEntity, string, GroupAttendanceStatus]> = [
    [demoYesterday, 'Breakfast', 'attended'],
    [demoYesterday, 'Morning Check-In & Goals', 'attended'],
    [demoYesterday, 'Weekend Community Meeting', 'attended'],
    [elenaYesterday, 'Breakfast', 'attended'],
    [elenaYesterday, 'Morning Check-In & Goals', 'attended'],
    [elenaYesterday, 'Weekend Community Meeting', 'attended'],
    [marcusYesterday, 'Breakfast', 'attended'],
    [marcusYesterday, 'Morning Check-In & Goals', 'missed'],
    [marcusYesterday, 'Weekend Community Meeting', 'missed'],
    [mayaYesterday, 'Breakfast', 'attended'],
    [mayaYesterday, 'Morning Check-In & Goals', 'attended'],
    [mayaYesterday, 'Weekend Community Meeting', 'attended'],
    [noahYesterday, 'Breakfast', 'attended'],
    [noahYesterday, 'Morning Check-In & Goals', 'declined'],
    [noahYesterday, 'Weekend Community Meeting', 'declined'],
    [sofiaYesterday, 'Breakfast', 'attended'],
    [owenYesterday, 'Breakfast', 'attended'],
    [lucasYesterday, 'Breakfast', 'attended'],
  ];
  for (const [day, groupName, status] of yesterdayAttendance) {
    await insertAttendance(manager, day, groupName, status);
  }
  const todayAttendance: ReadonlyArray<[DayPlanEntity, string, GroupAttendanceStatus]> = [
    [demoToday, 'Breakfast', 'attended'],
    [elenaToday, 'Breakfast', 'attended'],
    [marcusToday, 'Breakfast', 'attended'],
    [hannahToday, 'Breakfast', 'attended'],
    [devonToday, 'Breakfast', 'missed'],
    [mayaToday, 'Breakfast', 'attended'],
    [noahToday, 'Breakfast', 'attended'],
    [sofiaToday, 'Breakfast', 'declined'],
    [owenToday, 'Breakfast', 'attended'],
    [priyaToday, 'Breakfast', 'attended'],
    [lucasToday, 'Breakfast', 'attended'],
  ];
  for (const [day, groupName, status] of todayAttendance) {
    await insertAttendance(manager, day, groupName, status);
  }

  // --- Care Requests (Messages, Meal Replacements, and Batched Visitations across all statuses) ---
  const reqTime = (minutesAgo: number) => iso(now - minutesAgo * minute);

  const staffMessages: ReadonlyArray<{
    patientId: string; recipientId: string; status: RequestStatus; createdAt: string; message: string;
  }> = [
    {
      patientId: demoPatient.id, recipientId: demoStaff.id, status: 'sent', createdAt: reqTime(15),
      message: 'Could we review my afternoon Gabapentin spacing before tomorrow’s group?',
    },
    {
      patientId: elena.id, recipientId: demoStaff.id, status: 'sent', createdAt: reqTime(20),
      message: 'Checking in on my evening Diazepam taper window — does 8:00 PM still look good tonight?',
    },
    {
      patientId: owen.id, recipientId: demoStaff.id, status: 'in-progress', createdAt: reqTime(85),
      message: 'Following up on yesterday’s blood pressure check before morning Lisinopril.',
    },
    {
      patientId: demoPatient.id, recipientId: therapistBennett.id, status: 'in-progress', createdAt: reqTime(125),
      message: 'Looking forward to this afternoon’s session — I brought my coping-skills worksheet.',
    },
    {
      patientId: demoPatient.id, recipientId: drMorales.id, status: 'completed', createdAt: reqTime(720),
      message: 'Morning Levothyroxine timing has been working smoothly before breakfast.',
    },
    {
      patientId: devon.id, recipientId: drMorales.id, status: 'sent', createdAt: reqTime(25),
      message: 'I woke up at 11:30 AM after a rough night and missed my morning round. Can you adjust today’s remaining schedule?',
    },
    {
      patientId: caleb.id, recipientId: cmAlvarez.id, status: 'sent', createdAt: reqTime(45),
      message: 'Could I get a printed copy of my intake orientation packet and this week’s group schedule?',
    },
    {
      patientId: priya.id, recipientId: nurseNair.id, status: 'sent', createdAt: reqTime(70),
      message: 'My shoulder tension feels much better today — can Dr. Okafor review stepping down Methocarbamol?',
    },
    {
      patientId: maya.id, recipientId: therapistBennett.id, status: 'in-progress', createdAt: reqTime(140),
      message: 'Could we spend ten minutes on grounding techniques before my family visit this weekend?',
    },
    {
      patientId: noah.id, recipientId: cmAlMansoor.id, status: 'in-progress', createdAt: reqTime(210),
      message: 'Confirming my neighborhood pharmacy address for next week’s outpatient discharge prescriptions.',
    },
    {
      patientId: marcus.id, recipientId: drMorales.id, status: 'completed', createdAt: reqTime(780),
      message: 'Mild headache from Bupropion completely went away after taking it with breakfast.',
    },
    {
      patientId: lucas.id, recipientId: techBrooks.id, status: 'completed', createdAt: reqTime(960),
      message: 'Thanks for setting up the extra chairs for evening reflection circle last night.',
    },
  ];
  await manager.insert(CareRequestEntity, staffMessages.map((msg) => ({ id: randomUUID(), ...msg })));

  const mealRequests: ReadonlyArray<{
    patientId: string; status: RequestStatus; createdAt: string; mealDate: string; meal: ReplacementMeal; notes: string;
  }> = [
    {
      patientId: demoPatient.id, status: 'sent', createdAt: reqTime(30),
      mealDate: tomorrow, meal: 'Chicken & Rice', notes: 'Extra vegetables if available.',
    },
    {
      patientId: elena.id, status: 'sent', createdAt: reqTime(35),
      mealDate: tomorrow, meal: 'Grilled Cheese', notes: 'Mild nausea this afternoon; hoping for something light tomorrow.',
    },
    {
      patientId: sofia.id, status: 'in-progress', createdAt: reqTime(110),
      mealDate: today, meal: 'Chicken & Rice', notes: 'Low-sodium seasoning if available.',
    },
    {
      patientId: grace.id, status: 'completed', createdAt: reqTime(600),
      mealDate: yesterday, meal: 'Hamburger', notes: 'No onions please.',
    },
  ];
  await manager.insert(CareRequestEntity, mealRequests.map((meal) => ({ id: randomUUID(), ...meal })));

  await insertVisitationBatch(manager, demoPatient.id, reqTime(40), [
    { visitorName: 'Sam Taylor', relation: 'Spouse', over18: true, status: 'approved' },
    { visitorName: 'Riley Taylor', relation: 'Sibling', over18: true, status: 'sent' },
  ]);
  await insertVisitationBatch(manager, hannah.id, reqTime(55), [
    { visitorName: 'Rachel Brooks', relation: 'Sister', over18: true, status: 'sent' },
    { visitorName: 'Owen Brooks', relation: 'Nephew', over18: false, status: 'sent' },
  ]);
  await insertVisitationBatch(manager, owen.id, reqTime(95), [
    { visitorName: 'Patrick Gallagher', relation: 'Father', over18: true, status: 'sent' },
  ]);
  await insertVisitationBatch(manager, noah.id, reqTime(360), [
    { visitorName: 'Ingrid Lindqvist', relation: 'Mother', over18: true, status: 'approved' },
    { visitorName: 'Lukas Lindqvist', relation: 'Brother', over18: true, status: 'rejected' },
  ]);

  const activePatientIds = [
    demoPatient.id, elena.id, marcus.id, hannah.id, devon.id, maya.id, noah.id,
    sofia.id, caleb.id, grace.id, owen.id, priya.id, lucas.id,
  ];
  await manager.insert(MutationReceiptEntity, {
    key: CLINIC_DATASET_KEY,
    request: JSON.stringify([CLINIC_DATASET_KEY, today]),
    response: JSON.stringify([...activePatientIds, avery.id]),
  });
  return activePatientIds;
}
