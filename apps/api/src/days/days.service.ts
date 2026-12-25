import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Temporal } from '@js-temporal/polyfill';
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AssignedMeeting, DayEditResult, DayPlan, DayRefreshChange, DaySummaryObligation, DayWrite, IdempotentWrite, Patient, PatientDaySummary, RegimenMedication, RevisionConflict } from '@medspread/contracts';
import { DataSource, type EntityManager, In, LessThanOrEqual } from 'typeorm';
import { appendScheduleActivity } from '../activity/schedule-activity';
import { readEffectiveGiven, readReceivedAdministrationIds, readReceivedAdministrations } from '../administrations/administration.reads';
import { MedicationEntity } from '../catalog/catalog.entities';
import { onConnection } from '../database/connection-queue';
import { checkVersion, idempotentWrite, versionConflict } from '../database/versioned-write';
import { ScheduledEventEntity } from '../events/event.entities';
import { customOccurrences } from '../events/event-occurrences';
import { badFields } from '../validation';
import { PatientEntity, PatientWindowRevisionEntity } from '../patients/patient.entities';
import { sameTimeZone } from '../scheduling/schedule-time';
import {
  addMeetingRevision, addRegimenRevision, addWindowRevision, findPatient, patientMeetings, patientRegimen,
  PatientsService, requireActivePatient, resolveMeeting,
} from '../patients/patients.service';
import { ClinicSettingsEntity } from '../settings/clinic-settings.entity';
import { DayMeetingEntity, DayMedicationEntity, DayPlanEntity, DoseObligationEntity, type StoredScheduleDay } from './day.entities';

type DayKey = { patientId: string; date: string } | { id: string };
const scheduleActivityActions = {
  medication: 'medication-changed', meeting: 'group-changed', window: 'medication-window-changed',
  refresh: 'inherited-settings-refreshed',
} as const;
type InheritedPatient = Pick<Patient, 'id' | 'medicationWindow' | 'archivedAt'>;
type InheritedDay = Pick<DayPlanEntity, 'date' | 'medicationWindow' | 'windowSource'>;

export async function findDay(manager: EntityManager, key: DayKey) {
  const day = await manager.findOneBy(DayPlanEntity, key);
  if (!day) throw new NotFoundException('Patient day not found.');
  return day;
}

export function clinicSettings(manager: EntityManager) {
  return manager.findOneByOrFail(ClinicSettingsEntity, { id: 1 });
}

export async function baselineWindow(manager: EntityManager, patient: InheritedPatient, date: string, clinic: ClinicSettingsEntity) {
  const revision = await manager.findOne(PatientWindowRevisionEntity, {
    where: { patientId: patient.id, effectiveDate: LessThanOrEqual(date) },
    order: { effectiveDate: 'DESC', version: 'DESC' },
  });
  const window = revision?.medicationWindow ?? patient.medicationWindow;
  return window
    ? { medicationWindow: window, windowSource: 'patient' as const }
    : { medicationWindow: { start: clinic.windowStart, end: clinic.windowEnd }, windowSource: 'clinic' as const };
}

async function dayState(manager: EntityManager, day: Pick<DayPlanEntity, 'id'>) {
  const medications = await manager.find(DayMedicationEntity, { where: { dayId: day.id }, order: { medicationId: 'ASC' } });
  const meetings: (DayMeetingEntity & { customEvent?: ScheduledEventEntity })[] = await manager.createQueryBuilder(DayMeetingEntity, 'assignment')
    .leftJoinAndMapOne('assignment.customEvent', ScheduledEventEntity, 'custom', 'custom.id = assignment.meetingId')
    .where('assignment.dayId = :dayId', { dayId: day.id }).orderBy('assignment.meetingId').getMany();
  return { medications, meetings };
}

type DayState = Awaited<ReturnType<typeof dayState>>;

function medicationSnapshot(row?: DayMedicationEntity): RegimenMedication | undefined {
  if (!row?.rules) return undefined;
  return { medicationId: row.medicationId, rules: row.rules, regimenStartAt: row.regimenStartAt };
}

function meetingSnapshot(row?: DayState['meetings'][number]): AssignedMeeting | undefined {
  if (!row?.rules) return undefined;
  return { meetingId: row.meetingId, rules: row.rules, ...(row.customEvent ? { customEventId: row.customEvent.id } : {}) };
}

function medicationTiming({ rules }: RegimenMedication) {
  return {
    requiredCount: rules.requiredCount, dailyMaximum: rules.dailyMaximum,
    allowedWindows: rules.allowedWindows.toSorted((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end)),
    fixedTimes: rules.fixedTimes.toSorted(),
    minIntervalMinutes: rules.minIntervalMinutes, maxIntervalMinutes: rules.maxIntervalMinutes,
    separations: rules.separations.toSorted((a, b) => a.medicationId.localeCompare(b.medicationId)),
  };
}

async function medicationTimingChanged(manager: EntityManager, current?: RegimenMedication, next?: RegimenMedication | null) {
  if (!current || !next) return Boolean(current || next);
  if (!isDeepStrictEqual(medicationTiming(current), medicationTiming(next))) return true;
  const before = current.rules.windowTimingOverride;
  const after = next.rules.windowTimingOverride;
  if (before === after || !next.rules.allowedWindows.length) return false;
  const catalog = before && after ? null : await manager.findOneBy(MedicationEntity, { id: next.medicationId });
  const inherited = catalog?.windowTimingPreference ?? 'any';
  return (before ?? inherited) !== (after ?? inherited);
}

function occursOn(entry: AssignedMeeting, date: string) {
  if (!entry.rules.weekdays) return true;
  const weekday = Temporal.PlainDate.from(date).dayOfWeek;
  return entry.rules.weekdays.some((day) => day === weekday);
}

export async function inheritedMeetings(manager: EntityManager, patient: Pick<Patient, 'id' | 'archivedAt'>, date: string) {
  const assigned = (await patientMeetings(manager, patient.id, date)).filter((entry) => occursOn(entry, date));
  const scheduled = patient.archivedAt ? [] : await customOccurrences(manager, patient.id, date);
  return [...assigned, ...scheduled].sort((left, right) => left.meetingId.localeCompare(right.meetingId));
}

function meetingTimingChanged(current?: AssignedMeeting, next?: AssignedMeeting | null) {
  return current?.rules.startTime !== next?.rules.startTime || current?.rules.durationMinutes !== next?.rules.durationMinutes;
}

function inheritedChanges<T, Row extends { overridden: boolean }>(
  rows: Row[], baseline: T[], rowId: (row: Row) => string, itemId: (item: T) => string,
  snapshot: (row: Row) => T | undefined,
) {
  const current = new Map(rows.map((row) => [rowId(row), row]));
  const ongoing = new Map(baseline.map((item) => [itemId(item), item]));
  const changes: { id: string; previous: T | undefined; next: T | undefined }[] = [];
  const ids = [...new Set([...current.keys(), ...ongoing.keys()])].sort();
  for (const id of ids) {
    const row = current.get(id);
    if (row?.overridden) continue;
    const previous = row && snapshot(row);
    const next = ongoing.get(id);
    if (!isDeepStrictEqual(previous, next)) changes.push({ id, previous, next });
  }
  return changes;
}

async function compareInheritance(manager: EntityManager, patient: InheritedPatient, day: InheritedDay, state: DayState, clinic: ClinicSettingsEntity) {
  const proposed = await baselineWindow(manager, patient, day.date, clinic);
  const window = day.windowSource !== 'day'
    && (day.windowSource !== proposed.windowSource || !isDeepStrictEqual(day.medicationWindow, proposed.medicationWindow))
    ? proposed : null;
  const medications = inheritedChanges(
    state.medications, await patientRegimen(manager, patient.id, day.date),
    (row) => row.medicationId, (item) => item.medicationId, medicationSnapshot,
  );
  const meetings = inheritedChanges(
    patient.archivedAt ? state.meetings.filter((row) => !row.customEvent) : state.meetings,
    await inheritedMeetings(manager, patient, day.date),
    (row) => row.meetingId, (item) => item.meetingId, meetingSnapshot,
  );
  return { window, medications, meetings };
}

async function refreshChanges(manager: EntityManager, patient: Patient, day: DayPlanEntity, state: DayState) {
  const { window, medications, meetings } = await compareInheritance(manager, patient, day, state, await clinicSettings(manager));
  const changes: DayRefreshChange[] = [];
  if (window) changes.push({ kind: 'window', before: day.medicationWindow, after: window.medicationWindow, source: window.windowSource });
  for (const { previous, next } of medications) {
    changes.push({ kind: 'medication', before: previous ?? null, after: next ?? null });
  }
  for (const { previous, next } of meetings) {
    changes.push({ kind: 'meeting', before: previous ?? null, after: next ?? null });
  }
  const review = changes.length ? {
    token: createHash('sha256').update(JSON.stringify([day.id, day.version, window, medications, meetings])).digest('hex'),
    changes,
  } : null;
  return { review, window, medications, meetings };
}

export async function readScheduleDay(manager: EntityManager, day: DayPlanEntity, loadedState?: DayState): Promise<StoredScheduleDay> {
  const state = loadedState ?? await dayState(manager, day);
  const obligations = state.medications.length ? await manager.find(DoseObligationEntity, {
    where: { dayMedicationId: In(state.medications.map((row) => row.id)) }, order: { dayMedicationId: 'ASC', ordinal: 'ASC' },
  }) : [];
  return {
    ...day, obligations,
    medications: state.medications.flatMap((row) => {
      const snapshot = medicationSnapshot(row);
      return snapshot ? [{ ...snapshot, id: row.id, source: row.overridden ? 'day' : 'patient' }] : [];
    }),
    meetings: state.meetings.flatMap((row) => {
      const snapshot = meetingSnapshot(row);
      return snapshot ? [{ ...snapshot, id: row.id, source: row.overridden ? 'day' : 'patient' }] : [];
    }),
  };
}

export async function readDay(manager: EntityManager, day: DayPlanEntity, patient: Patient): Promise<DayPlan> {
  const state = await dayState(manager, day);
  const { review } = await refreshChanges(manager, patient, day, state);
  const schedule = await readScheduleDay(manager, day, state);
  const given = schedule.obligations.some(({ status }) => status === 'given')
    ? (await readEffectiveGiven(manager, day.patientId, day.id)).filter(({ occurredAt }) => occurredAt)
    : [];
  return {
    ...schedule,
    ...(given.length > 0 && { givenAtByObligation: Object.fromEntries(given.map(({ obligationId, occurredAt }) => [obligationId, occurredAt])) }),
    patientVersion: patient.version, needsRefresh: review !== null, refreshReview: review,
    scheduledCarryovers: [], scheduleCarryForward: [],
    receivedAdministrations: await readReceivedAdministrations(manager, day),
  };
}

// The first cause from the last failed attempt at each unapproved day's current version. A preview with
// trial changes tests times nobody has saved, so it says nothing about the day. An unreadable result is
// passed over, so it can't fail the summaries of every patient.
async function readScheduleCauses(manager: EntityManager, date: string, patientId?: string) {
  const validResult = 'CASE WHEN json_valid(proposal.result) THEN proposal.result END';
  const rows = await manager.query(`
    SELECT proposal.day_id AS dayId, json_extract(${validResult}, '$.conflicts[0].message') AS cause
    FROM schedule_proposal proposal
    JOIN day_plan day ON day.id = proposal.day_id
    JOIN patient ON patient.id = day.patient_id AND patient.archived_at IS NULL
    WHERE day.date = ? AND day.schedule_status <> 'approved' AND proposal.overrides IS NULL
      AND json_extract(${validResult}, '$.status') IN ('infeasible', 'context-required', 'search-limit')
      AND json_extract(${validResult}, '$.inputVersion') = day.version
      ${patientId ? 'AND day.patient_id = ?' : ''}
    ORDER BY proposal.created_at, proposal.rowid
  `, patientId ? [date, patientId] : [date]) as { dayId: string; cause: unknown }[];
  // Later attempts replace earlier ones.
  return new Map(rows.map(({ dayId, cause }) => [dayId, typeof cause === 'string' ? cause : undefined]));
}

function readSummaryObligations(manager: EntityManager, date: string, patientId?: string) {
  const validMedication = 'CASE WHEN json_valid(dose.medication) THEN dose.medication END';
  const query = manager.createQueryBuilder(DoseObligationEntity, 'dose')
    .innerJoin(DayMedicationEntity, 'med', 'med.id = dose.day_medication_id')
    .innerJoin(DayPlanEntity, 'day', 'day.id = med.day_id')
    .innerJoin(PatientEntity, 'patient', 'patient.id = day.patient_id AND patient.archived_at IS NULL')
    .select('dose.id', 'id').addSelect('dose.ordinal', 'ordinal').addSelect('dose.status', 'status')
    .addSelect('day.id', 'dayId').addSelect('dose.current_planned_at', 'currentPlannedAt')
    .addSelect(`json_extract(${validMedication}, '$.rules.name')`, 'name')
    .addSelect(`json_extract(${validMedication}, '$.rules.strengthForm')`, 'strengthForm')
    .where('day.date = :date', { date })
    .orderBy('dose.day_medication_id', 'ASC').addOrderBy('dose.ordinal', 'ASC');
  if (patientId) query.andWhere('day.patient_id = :patientId', { patientId });
  return query.getRawMany<Omit<DaySummaryObligation, 'medication'> & { dayId: string; name: unknown; strengthForm: unknown }>();
}

function readSummaryDays(manager: EntityManager, date: string, patientId?: string) {
  const query = manager.createQueryBuilder(DayPlanEntity, 'day')
    .innerJoin(PatientEntity, 'patient', 'patient.id = day.patient_id AND patient.archived_at IS NULL')
    .select('day.id', 'id').addSelect('day.patient_id', 'patientId').addSelect('day.timezone', 'timezone')
    .addSelect('day.schedule_status', 'scheduleStatus').addSelect('day.medication_window', 'medicationWindow')
    .addSelect('day.window_source', 'windowSource')
    .where('day.date = :date', { date });
  if (patientId) query.andWhere('day.patient_id = :patientId', { patientId });
  return query.getRawMany<Pick<DayPlanEntity, 'id' | 'patientId' | 'timezone' | 'scheduleStatus' | 'windowSource'> & {
    medicationWindow: string;
  }>();
}

export async function readApprovedSchedule(manager: EntityManager, day: DayPlanEntity | null, patient: Patient, timezone: string) {
  if (day?.scheduleStatus !== 'approved' || !sameTimeZone(day.timezone, timezone)) return null;
  const state = await dayState(manager, day);
  const { window, medications } = await compareInheritance(manager, patient, day, state, await clinicSettings(manager));
  return window || medications.length ? null : readScheduleDay(manager, day, state);
}

function isOutstanding(dose: DoseObligationEntity) {
  return dose.status === 'pending' || dose.status === 'delayed';
}

export async function reconcileObligations(
  manager: EntityManager, day: DayPlanEntity, row: DayMedicationEntity, medication: RegimenMedication | null,
  confirmPinnedCancellation: boolean, preserveRecordedExcess = false,
) {
  const existing = await manager.find(DoseObligationEntity, {
    where: { dayMedicationId: row.id }, order: { ordinal: 'ASC' },
  });
  const outstanding = existing.filter(isOutstanding);
  const resolvedCount = existing.filter((dose) => !isOutstanding(dose) && dose.status !== 'cancelled').length;
  const required = medication?.rules.requiredCount ?? 0;
  if (medication && required < resolvedCount && !preserveRecordedExcess) {
    versionConflict(day.version, 'Required count cannot be lower than the number of recorded outcomes.');
  }

  // A removal cancels outstanding obligations only. Recorded outcomes still count when re-added.
  const desiredOutstanding = medication ? Math.max(0, required - resolvedCount) : 0;
  const cancelCount = Math.max(0, outstanding.length - desiredOutstanding);
  const cancellationOrder = outstanding.toSorted((a, b) => {
    const firstTime = a.currentPlannedAt ?? a.pinnedAt;
    const secondTime = b.currentPlannedAt ?? b.pinnedAt;
    return Number(Boolean(a.pinnedAt)) - Number(Boolean(b.pinnedAt))
      || Number(!secondTime) - Number(!firstTime)
      || (secondTime ?? '').localeCompare(firstTime ?? '')
      || b.ordinal - a.ordinal;
  });
  const cancelled = new Set(cancellationOrder.slice(0, cancelCount));
  if (!confirmPinnedCancellation && [...cancelled].some((dose) => dose.pinnedAt)) {
    versionConflict(day.version, 'Confirm cancellation of pinned doses to continue.', 'pinned-cancellation');
  }
  const updates = outstanding.filter((dose) => cancelled.has(dose)
    || (medication && !isDeepStrictEqual(dose.medication, medication)));
  for (const dose of updates) {
    if (cancelled.has(dose)) {
      dose.status = 'cancelled';
      dose.cancellationReason = medication ? 'Required daily count reduced.' : 'Medication removed from the day.';
    } else if (medication) {
      dose.medication = medication;
    }
  }
  if (updates.length) await manager.save(DoseObligationEntity, updates);

  if (medication && desiredOutstanding > outstanding.length) {
    const lastOrdinal = existing.at(-1)?.ordinal ?? 0;
    const additions = Array.from({ length: desiredOutstanding - outstanding.length }, (_, index) => ({
      id: randomUUID(), dayMedicationId: row.id, ordinal: lastOrdinal + index + 1, medication,
      status: 'pending' as const, originalScheduledAt: null, currentPlannedAt: null, pinnedAt: null, cancellationReason: null,
    }));
    await manager.save(DoseObligationEntity, additions, { chunk: 100 });
  }
}

async function setMedication(
  manager: EntityManager, day: DayPlanEntity, current: DayMedicationEntity | undefined, medicationId: string,
  value: RegimenMedication | null, overridden: boolean, confirmPinnedCancellation = false,
) {
  const row = manager.create(DayMedicationEntity, {
    id: current?.id ?? randomUUID(), dayId: day.id, medicationId,
    rules: value?.rules ?? null, regimenStartAt: value?.regimenStartAt ?? null, overridden,
  });
  await manager.save(DayMedicationEntity, row);
  await reconcileObligations(manager, day, row, value, confirmPinnedCancellation);
}

async function setMeeting(
  manager: EntityManager, day: DayPlanEntity, current: DayMeetingEntity | undefined, meetingId: string,
  value: AssignedMeeting | null, overridden: boolean,
) {
  await manager.save(DayMeetingEntity, {
    id: current?.id ?? randomUUID(), dayId: day.id, meetingId, rules: value?.rules ?? null, overridden,
  });
}

export async function ensurePatientDay(
  manager: EntityManager, patient: Patient, date: string, configuredClinic?: ClinicSettingsEntity,
) {
  const patientId = patient.id;
  const existing = await manager.findOneBy(DayPlanEntity, { patientId, date });
  if (existing) return existing;
  requireActivePatient(patient);
  const clinic = configuredClinic ?? await clinicSettings(manager);
  const day = manager.create(DayPlanEntity, {
    id: randomUUID(), patientId, date, timezone: clinic.timezone, version: 1, scheduleCarryForward: [], scheduleStatus: 'draft',
    scheduleFrom: null,
    ...await baselineWindow(manager, patient, date, clinic),
  });
  await manager.insert(DayPlanEntity, day);
  for (const entry of await patientRegimen(manager, patientId, date)) {
    await setMedication(manager, day, undefined, entry.medicationId, entry, false);
  }
  for (const entry of await inheritedMeetings(manager, patient, date)) {
    await setMeeting(manager, day, undefined, entry.meetingId, entry, false);
  }
  return day;
}

@Injectable()
export class DaysService {
  private readonly logger = new Logger(DaysService.name);

  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(PatientsService) private readonly patients: PatientsService,
  ) {}

  get(key: DayKey): Promise<DayPlan> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const day = await findDay(manager, key);
      return readDay(manager, day, await findPatient(manager, day.patientId));
    });
  }

  summaries(date: string, patientId?: string): Promise<PatientDaySummary[]> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const roster = manager.createQueryBuilder(PatientEntity, 'patient')
        .select('patient.id', 'id').addSelect('patient.medication_window', 'medicationWindow')
        .where('patient.archived_at IS NULL');
      if (patientId) roster.andWhere('patient.id = :patientId', { patientId });
      const patients = await roster.getRawMany<{ id: string; medicationWindow: string | null }>();
      if (!patients.length) return [];
      const days = await readSummaryDays(manager, date, patientId);
      if (!days.length) return patients.map((patient) => ({ patientId: patient.id, issue: 'No schedule yet' }));
      const byPatient = new Map(days.map((day) => [day.patientId, day]));
      const clinic = await clinicSettings(manager);
      const dosesByDay = Map.groupBy(await readSummaryObligations(manager, date, patientId), (dose) => dose.dayId);
      const receivedByPatient = Map.groupBy(await readReceivedAdministrationIds(manager, date, patientId), (event) => event.patientId);
      const causes = await readScheduleCauses(manager, date, patientId);
      const summaries: PatientDaySummary[] = [];
      for (const patient of patients) {
        const day = byPatient.get(patient.id);
        if (!day) {
          summaries.push({ patientId: patient.id, issue: 'No schedule yet' });
          continue;
        }
        try {
          const state = await dayState(manager, day);
          const defaults: InheritedPatient = {
            id: patient.id, archivedAt: null,
            medicationWindow: patient.medicationWindow === null ? null
              : JSON.parse(patient.medicationWindow) as InheritedPatient['medicationWindow'],
          };
          const inherited = { date, windowSource: day.windowSource, medicationWindow: JSON.parse(day.medicationWindow) as DayPlan['medicationWindow'] };
          const { window, medications, meetings } = await compareInheritance(manager, defaults, inherited, state, clinic);
          const obligations = (dosesByDay.get(day.id) ?? []).map(({ id, ordinal, status, currentPlannedAt, name, strengthForm }) => {
            if (typeof name !== 'string' || typeof strengthForm !== 'string') throw new Error('Invalid medication snapshot.');
            return { id, ordinal, status, currentPlannedAt, medication: { rules: { name, strengthForm } } };
          });
          const cause = causes.get(day.id);
          summaries.push({
            patientId: patient.id,
            day: {
              ...(cause && { scheduleCause: cause }),
              date, timezone: day.timezone, scheduleStatus: day.scheduleStatus,
              needsRefresh: Boolean(window || medications.length || meetings.length),
              obligations,
              scheduledCarryovers: [],
              receivedAdministrations: (receivedByPatient.get(patient.id) ?? []).map(({ obligationId }) => ({ obligationId })),
            },
          });
        } catch {
          this.logger.warn('A patient day summary could not be read.');
          summaries.push({ patientId: patient.id, issue: 'Schedule unavailable' });
        }
      }
      return summaries;
    });
  }

  // `precondition` runs in the transaction that writes the day, and throws to refuse the write.
  create(
    patientId: string, date: string, input: IdempotentWrite,
    precondition?: (manager: EntityManager, patient: Patient) => Promise<void>,
  ): Promise<DayPlan> {
    return idempotentWrite(this.database, ['day:create', patientId, date].join(':'), input, async (manager, changed) => {
      const patient = await findPatient(manager, patientId);
      await precondition?.(manager, patient);
      changed(patientId);
      return readDay(manager, await ensurePatientDay(manager, patient, date), patient);
    });
  }

  update(patientId: string, date: string, input: DayWrite): Promise<DayEditResult> {
    return idempotentWrite(this.database, ['day:update', patientId, date].join(':'), input, async (manager, changed) => {
      const day = await findDay(manager, { patientId, date });
      checkVersion(day.version, input.expectedVersion);
      const patient = await findPatient(manager, patientId);
      requireActivePatient(patient);
      if ('scope' in input && input.scope === 'future' && input.expectedPatientVersion !== patient.version) {
        throw new ConflictException({
          statusCode: 409,
          message: 'The ongoing patient settings have changed. Reload and review the current revision.',
          currentVersion: day.version,
          currentPatientVersion: patient.version,
        } satisfies RevisionConflict);
      }
      const state = await dayState(manager, day);
      let scheduleTimingChanged = false;
      switch (input.kind) {
        case 'medication': {
          const current = state.medications.find((row) => row.medicationId === input.medicationId);
          const value = await this.patients.resolveMedication(manager, input, medicationSnapshot(current));
          scheduleTimingChanged = await medicationTimingChanged(manager, medicationSnapshot(current), value);
          if (input.scope === 'future') {
            const baseline = (await patientRegimen(manager, patientId, date)).find((row) => row.medicationId === input.medicationId);
            await this.patients.resolveMedication(manager, { ...input, value: value?.rules ?? null }, baseline);
            await addRegimenRevision(manager, patient, date, input.medicationId, value);
          }
          await setMedication(manager, day, current, input.medicationId, value, input.scope !== 'future', input.confirmPinnedCancellation);
          break;
        }
        case 'meeting': {
          const current = state.meetings.find((row) => row.meetingId === input.meetingId);
          const previous = meetingSnapshot(current);
          const future = input.scope === 'future';
          if (current?.customEvent) {
            if (future) badFields([{ field: 'scope', message: 'Use Events to change the shared schedule.' }]);
            if (!previous) badFields([{ field: 'meetingId', message: 'Choose an event assigned to this patient day.' }]);
            const value = input.value === null ? null : { ...previous, rules: input.value ?? previous.rules };
            scheduleTimingChanged = meetingTimingChanged(previous, value);
            await setMeeting(manager, day, current, input.meetingId, value, true);
            break;
          }
          const baseline = future
            ? (await patientMeetings(manager, patientId, date)).find((row) => row.meetingId === input.meetingId)
            : undefined;
          const value = await resolveMeeting(manager, input, previous ?? baseline);
          if (future) {
            await resolveMeeting(manager, { ...input, value: value?.rules ?? null }, baseline);
            await addMeetingRevision(manager, patient, date, input.meetingId, value);
          }
          const occurrence = future && value && !occursOn(value, date) ? null : value;
          scheduleTimingChanged = meetingTimingChanged(previous, occurrence);
          if (current || occurrence || !future) {
            await setMeeting(manager, day, current, input.meetingId, occurrence, !future);
          }
          break;
        }
        case 'window':
          scheduleTimingChanged = !isDeepStrictEqual(day.medicationWindow, input.value);
          if (input.scope === 'future') await addWindowRevision(manager, patient, date, input.value);
          day.medicationWindow = input.value;
          day.windowSource = input.scope === 'future' ? 'patient' : 'day';
          break;
        case 'refresh': {
          const changes = await refreshChanges(manager, patient, day, state);
          if (changes.review?.token !== input.baselineToken) {
            versionConflict(day.version, 'The inherited settings changed. Review the current changes before refreshing.', 'baseline-changed');
          }
          if (changes.window) {
            scheduleTimingChanged = !isDeepStrictEqual(day.medicationWindow, changes.window.medicationWindow);
            Object.assign(day, changes.window);
          }
          for (const entry of changes.medications) {
            scheduleTimingChanged ||= await medicationTimingChanged(manager, entry.previous, entry.next);
            await setMedication(manager, day, state.medications.find((row) => row.medicationId === entry.id), entry.id,
              entry.next ?? null, false, input.confirmPinnedCancellation);
          }
          for (const entry of changes.meetings) {
            scheduleTimingChanged ||= meetingTimingChanged(entry.previous, entry.next);
            await setMeeting(manager, day, state.meetings.find((row) => row.meetingId === entry.id), entry.id, entry.next ?? null, false);
          }
          break;
        }
      }
      day.version += 1;
      if (scheduleTimingChanged && day.scheduleStatus === 'approved') day.scheduleStatus = 'needs-review';
      await manager.save(DayPlanEntity, day);
      await appendScheduleActivity(manager, day, scheduleActivityActions[input.kind]);
      changed(patientId);
      return { ...await readDay(manager, day, patient), scheduleTimingChanged };
    });
  }
}
