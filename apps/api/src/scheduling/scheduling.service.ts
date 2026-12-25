import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  DayEditResult, ScheduleApplyInput, ScheduleInput, ScheduleOverrides, SchedulePinInput, SchedulePreviewInput, ScheduleProposal,
} from '@medspread/contracts';
import { DataSource, type EntityManager, In } from 'typeorm';
import { appendScheduleActivity } from '../activity/schedule-activity';
import { MedicationEntity } from '../catalog/catalog.entities';
import { onConnection } from '../database/connection-queue';
import { checkVersion, idempotentWrite, readReceipt, versionConflict } from '../database/versioned-write';
import { DayMeetingEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { clinicSettings, findDay, readDay, readScheduleDay } from '../days/days.service';
import { findPatient, requireActivePatient } from '../patients/patients.service';
import { badFields } from '../validation';
import { runScheduler } from './run-scheduler';
import { ScheduleActuals } from './schedule-actuals';
import { compareId, outstanding, selectedDoses } from './schedule-context';
import { ScheduleProposalEntity } from './schedule-proposal.entity';
import { buildCalendar, iso, localDateAt, localTimeAt, occurrences, sameTimeZone, windowOpening, within } from './schedule-time';

function contextFingerprint(
  { day: { scheduleFrom: savedFrom, ...day }, actualAdministrations }: ScheduleInput,
  scheduleFrom: string | null, administrationEventId: string | null, overrides: ScheduleOverrides | null,
) {
  const source: unknown[] = savedFrom || scheduleFrom ? [day, actualAdministrations, savedFrom, scheduleFrom] : [day, actualAdministrations];
  // Earlier full-window proposals with same-day actuals could assign slots before those actuals.
  if (!scheduleFrom && actualAdministrations.some(({ occurredAt }) => localDateAt(Date.parse(occurredAt), day.timezone) === day.date)) {
    source.push('after-latest-actual');
  }
  if (administrationEventId) source.push(administrationEventId);
  if (overrides) source.push(overrides);
  // Preserve fingerprints of full-day proposals created before the adjustment migration.
  return createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

function proposalDay({ day }: ScheduleInput, scheduleFrom: string | null, overrides: ScheduleOverrides | null) {
  if (scheduleFrom && localDateAt(Date.parse(scheduleFrom), day.timezone) !== day.date) {
    badFields([{ field: 'scheduleFrom', message: 'Choose a time on this clinic day.' }]);
  }
  let { meetings, obligations } = day;
  let moved;
  if (overrides?.meeting) {
    const { assignmentId, startTime } = overrides.meeting;
    const meeting = meetings.find(({ id }) => id === assignmentId);
    if (!meeting) badFields([{ field: 'overrides.meeting.assignmentId', message: 'Choose a group on this day.' }]);
    if (!occurrences(day, startTime).length) {
      badFields([{ field: 'overrides.meeting.startTime', message: 'Choose an existing local time for this group.' }]);
    }
    if (meeting.rules.startTime !== startTime) {
      const changed = { ...meeting, source: 'day' as const, rules: { ...meeting.rules, startTime } };
      meetings = meetings.map((entry) => entry.id === assignmentId ? changed : entry);
      moved = changed;
    }
  }
  if (overrides?.pin) {
    const { obligationId, pinnedAt } = overrides.pin;
    const dose = obligations.find(({ id }) => id === obligationId);
    if (!dose || !outstanding(dose)) {
      badFields([{ field: 'overrides.pin.obligationId', message: 'Choose an outstanding dose on this day.' }]);
    }
    const timestamp = Date.parse(pinnedAt);
    const localTime = localTimeAt(timestamp, day.timezone);
    if (!/:(00|30)$/.test(localTime) || !occurrences(day, localTime).some(({ epochMilliseconds }) => epochMilliseconds === timestamp)) {
      badFields([{ field: 'overrides.pin.pinnedAt', message: 'Choose a half-hour slot on this clinic day.' }]);
    }
    obligations = obligations.map((entry) => entry.id === obligationId ? { ...entry, pinnedAt } : entry);
  }
  return { day: { ...day, scheduleFrom, meetings, obligations }, moved };
}

// A start as the window opens asks for the whole day, so no start applies and a saved one is dropped.
function requestedStart({ day }: ScheduleInput, requested: string | undefined, saved: string | null) {
  if (requested === undefined) return saved;
  const time = Date.parse(requested);
  const opens = windowOpening(day);
  return opens !== undefined && time <= opens && localDateAt(time, day.timezone) === day.date ? null : requested;
}

function medicationComponent(input: ScheduleInput, startingId: string) {
  const medicationIds = new Set(input.day.medications.map(({ medicationId }) => medicationId));
  for (const dose of input.day.obligations) if (dose.status === 'given') medicationIds.add(dose.medication.medicationId);
  const connected = new Map([...medicationIds].map((id) => [id, new Set<string>()]));
  // Given doses retain the separation rules that applied when they were recorded.
  const actuals = input.day.obligations.filter((dose) => dose.status === 'given').map((dose) => dose.medication);
  for (const medication of [...input.day.medications, ...actuals]) {
    for (const separation of medication.rules.separations) {
      if (!medicationIds.has(separation.medicationId)) continue;
      connected.get(medication.medicationId)!.add(separation.medicationId);
      connected.get(separation.medicationId)!.add(medication.medicationId);
    }
  }
  const component = new Set([startingId]);
  for (const id of component) for (const other of connected.get(id) ?? []) component.add(other);
  return [...component].sort(compareId);
}

interface AutomaticReplan {
  medicationIds: string[];
  scheduleStatusBeforeRecord: DayPlanEntity['scheduleStatus'];
}

function proposalData({ id, dayId, createdAt, solverMs, result }: ScheduleProposalEntity): ScheduleProposal {
  return { id, dayId, createdAt, solverMs, result };
}

@Injectable()
export class SchedulingService {
  private workerTail: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(ScheduleActuals) private readonly actuals: ScheduleActuals,
  ) {}

  private async snapshot(manager: EntityManager, dayId: string, expectedVersion: number) {
    const day = await findDay(manager, { id: dayId });
    checkVersion(day.version, expectedVersion);
    const patient = await findPatient(manager, day.patientId);
    requireActivePatient(patient);
    const scheduleDay = await readScheduleDay(manager, day);
    const inherited = scheduleDay.medications.filter(({ rules }) => !rules.windowTimingOverride).map(({ medicationId }) => medicationId);
    const catalog = inherited.length ? await manager.find(MedicationEntity, {
      select: { id: true, windowTimingPreference: true }, where: { id: In(inherited) },
    }) : [];
    const preferences = new Map(catalog.map(({ id, windowTimingPreference }) => [id, windowTimingPreference]));
    scheduleDay.medications = scheduleDay.medications.map((medication) => {
      const { medicationId, rules } = medication;
      const windowTimingPreference = rules.windowTimingOverride ?? preferences.get(medicationId) ?? 'any';
      // Preserve fingerprints when a legacy snapshot already produced the same effective timing.
      return windowTimingPreference === (rules.windowTimingPreference ?? 'any') ? medication
        : { ...medication, rules: { ...rules, windowTimingPreference } };
    });
    const input: ScheduleInput = {
      day: scheduleDay,
      neighbors: [],
      actualAdministrations: (await this.actuals.read(manager, day.patientId, day.id))
        .toSorted((a, b) => compareId(a.obligationId, b.obligationId)),
      now: null,
    };
    return { day, patient, input };
  }

  private async automaticReplan(
    manager: EntityManager, input: ScheduleInput, dayId: string, expectedVersion: number, eventId: string,
  ): Promise<AutomaticReplan> {
    const rows = await manager.query(`
      SELECT med.medication_id AS medicationId,
        json_extract(receipt.response, '$.scheduleStatusBeforeRecord') AS scheduleStatusBeforeRecord
      FROM administration_event event
      JOIN dose_obligation dose ON dose.id = event.obligation_id
      JOIN day_medication med ON med.id = dose.day_medication_id
      JOIN day_plan owner ON owner.id = med.day_id
      JOIN mutation_receipt receipt ON json_extract(receipt.response, '$.event.id') = event.id
      WHERE event.id = ? AND owner.id = ? AND owner.version = ? AND event.status = 'given' AND dose.status = 'given'
        AND event.receiving_date = owner.date
        AND json_extract(receipt.response, '$.ownerDayVersion') = ?
        AND json_extract(receipt.request, '$[0]') LIKE 'administration:%'
        AND NOT EXISTS (SELECT 1 FROM administration_event successor WHERE successor.supersedes_event_id = event.id)
    `, [eventId, dayId, expectedVersion, expectedVersion]) as {
      medicationId: string; scheduleStatusBeforeRecord: DayPlanEntity['scheduleStatus'];
    }[];
    const eligible = rows[0];
    if (eligible?.scheduleStatusBeforeRecord !== 'approved' && eligible?.scheduleStatusBeforeRecord !== 'needs-review') {
      versionConflict(expectedVersion, 'This administration is no longer eligible for automatic replanning.', 'schedule-context-changed');
    }
    return {
      medicationIds: medicationComponent(input, eligible.medicationId),
      scheduleStatusBeforeRecord: eligible.scheduleStatusBeforeRecord,
    };
  }

  // A timezone change leaves a passed date's version alone, so automatic writes check the date too.
  private async checkStillToday(manager: EntityManager, { date, timezone, version }: DayPlanEntity) {
    const saved = (await clinicSettings(manager)).timezone;
    if (localDateAt(Date.now(), saved) !== date || !sameTimeZone(timezone, saved)) {
      versionConflict(version, 'This day is no longer today in the clinic timezone.', 'schedule-context-changed');
    }
  }

  async preview(dayId: string, request: SchedulePreviewInput, origin: 'staff' | 'automatic' = 'staff'): Promise<ScheduleProposal> {
    const route = 'schedule:preview:' + dayId;
    const initial = await onConnection(this.database, () => this.database.transaction(async (manager) => {
      const receipt = await readReceipt<ScheduleProposal>(manager, route, request);
      if (receipt) return { receipt };
      const context = await this.snapshot(manager, dayId, request.expectedVersion);
      const automatic = request.administrationEventId
        ? await this.automaticReplan(manager, context.input, dayId, request.expectedVersion, request.administrationEventId)
        : null;
      return { context: { ...context, automatic } };
    }));
    if (initial.receipt) return initial.receipt;
    const { day, input, automatic } = initial.context!;
    const scheduleFrom = requestedStart(input, request.scheduleFrom, day.scheduleFrom);
    const overrides = request.overrides ?? null;
    const proposed = proposalDay(input, scheduleFrom, overrides);
    const administrationEventId = request.administrationEventId ?? null;
    const fingerprint = contextFingerprint(input, scheduleFrom, administrationEventId, overrides);
    const solving = this.workerTail.then(() => runScheduler({
      ...input, day: proposed.day,
      ...(request.remainingOnly !== undefined && { remainingOnly: request.remainingOnly }),
      ...(automatic && { medicationIds: automatic.medicationIds, remainingOnly: true }),
    }));
    this.workerTail = solving.catch(() => undefined);
    const computed = await solving;
    return idempotentWrite(this.database, route, request, async (manager) => {
      const current = await this.snapshot(manager, dayId, request.expectedVersion);
      if (origin === 'automatic') await this.checkStillToday(manager, current.day);
      const currentAutomatic = administrationEventId
        ? await this.automaticReplan(manager, current.input, dayId, request.expectedVersion, administrationEventId)
        : null;
      if (contextFingerprint(current.input, scheduleFrom, administrationEventId, overrides) !== fingerprint
        || JSON.stringify(currentAutomatic) !== JSON.stringify(automatic)) {
        versionConflict(current.day.version, 'Scheduling context changed during the preview. Generate a new proposal.', 'schedule-context-changed');
      }
      const proposal = {
        id: randomUUID(), dayId, createdAt: iso(Date.now()), contextFingerprint: fingerprint, scheduleFrom,
        administrationEventId, overrides, ...computed,
      };
      await manager.insert(ScheduleProposalEntity, proposal);
      return proposalData(proposal);
    });
  }

  // The origin is chosen by the caller inside the API. No HTTP request can set it.
  apply(dayId: string, request: ScheduleApplyInput, origin: 'staff' | 'automatic' = 'staff') {
    return idempotentWrite(this.database, 'schedule:apply:' + dayId, request, async (manager, changed) => {
      const { day, patient, input } = await this.snapshot(manager, dayId, request.expectedVersion);
      if (origin === 'automatic') await this.checkStillToday(manager, day);
      // Ongoing settings can change without changing the day's version.
      if (origin === 'automatic' && (await readDay(manager, day, patient)).needsRefresh) {
        versionConflict(day.version, 'The ongoing settings changed. Staff need to review this day.', 'schedule-context-changed');
      }
      const proposal = await manager.findOneBy(ScheduleProposalEntity, { id: request.proposalId, dayId });
      if (!proposal) throw new NotFoundException('Schedule proposal not found on this day.');
      const { result } = proposal;
      const automatic = proposal.administrationEventId
        ? await this.automaticReplan(manager, input, dayId, request.expectedVersion, proposal.administrationEventId)
        : null;
      if (proposal.contextFingerprint !== contextFingerprint(input, proposal.scheduleFrom, proposal.administrationEventId, proposal.overrides)
        || result.inputVersion !== day.version) {
        versionConflict(day.version, 'Scheduling context changed. Generate a new proposal.', 'schedule-context-changed');
      }
      if (result.status !== 'optimal' && result.status !== 'feasible') {
        versionConflict(day.version, 'Only a complete feasible schedule can be approved.', 'schedule-incomplete');
      }
      const scopedInput = automatic ? { ...input, medicationIds: automatic.medicationIds } : input;
      const expected = new Set(selectedDoses(scopedInput).map(({ dose }) => dose.id));
      for (const { obligationId, ownerDayId } of result.assignments) {
        if (ownerDayId !== day.id || !expected.delete(obligationId)) {
          versionConflict(day.version, 'A dose is no longer eligible for this proposal. Generate a new proposal.', 'schedule-context-changed');
        }
      }
      if (expected.size || result.unresolved.length) {
        versionConflict(day.version, 'The outstanding obligations changed. Generate a new proposal.', 'schedule-context-changed');
      }
      const proposed = proposalDay(input, proposal.scheduleFrom, proposal.overrides);
      const doses = new Map(proposed.day.obligations.map((dose) => [dose.id, dose]));
      const updates: DoseObligationEntity[] = [];
      for (const assignment of result.assignments) {
        const dose = doses.get(assignment.obligationId)!;
        dose.originalScheduledAt ??= assignment.scheduledAt;
        dose.currentPlannedAt = assignment.scheduledAt;
        updates.push(dose);
      }
      if (updates.length) await manager.save(DoseObligationEntity, updates, { chunk: 100 });
      if (proposed.moved) {
        await manager.update(DayMeetingEntity, proposed.moved.id, { rules: proposed.moved.rules, overridden: true });
      }
      day.version += 1;
      const untouchedComplete = input.day.obligations.every((dose) => !outstanding(dose)
        || automatic?.medicationIds.includes(dose.medication.medicationId) || dose.currentPlannedAt !== null);
      day.scheduleStatus = !automatic || (automatic.scheduleStatusBeforeRecord === 'approved' && untouchedComplete)
        ? 'approved' : day.scheduleStatus;
      day.scheduleFrom = proposal.scheduleFrom;
      await manager.update(DayPlanEntity, day.id, {
        version: day.version, scheduleStatus: day.scheduleStatus, scheduleFrom: day.scheduleFrom,
      });
      await appendScheduleActivity(manager, day, origin === 'automatic' ? 'schedule-generated' : 'schedule-applied');
      changed(day.patientId);
      return readDay(manager, day, patient);
    });
  }

  pin(dayId: string, doseId: string, request: SchedulePinInput): Promise<DayEditResult> {
    return idempotentWrite(this.database, 'schedule:pin:' + dayId + ':' + doseId, request, async (manager, changed) => {
      const { day, patient, input } = await this.snapshot(manager, dayId, request.expectedVersion);
      const dose = input.day.obligations.find(({ id }) => id === doseId);
      if (!dose) throw new NotFoundException('Dose obligation not found on this day.');
      if (!outstanding(dose)) versionConflict(day.version, 'Only outstanding doses can be pinned or unpinned.');
      if (request.pinnedAt !== null) {
        const pinnedAt = Date.parse(request.pinnedAt);
        if (day.scheduleFrom && pinnedAt < Date.parse(day.scheduleFrom)) {
          badFields([{ field: 'pinnedAt', message: 'Choose a slot at or after the saved resume time.' }]);
        }
        const calendar = buildCalendar(input);
        const slot = calendar.available.find(({ time }) => time === pinnedAt);
        const windows = dose.medication.rules.allowedWindows;
        if (!slot || calendar.meetingGaps.length || (windows.length && !windows.some((window) => within(slot.localTime, window)))) {
          const meeting = calendar.blockingMeeting(pinnedAt);
          badFields([{ field: 'pinnedAt', message: meeting
            ? `This time overlaps ${meeting}. Choose a time outside the event.`
            : 'Use an available half-hour instant inside the medication windows.' }]);
        }
      }
      const scheduleTimingChanged = dose.pinnedAt !== request.pinnedAt;
      await manager.update(DoseObligationEntity, doseId, { pinnedAt: request.pinnedAt });
      day.version += 1;
      if (scheduleTimingChanged && day.scheduleStatus === 'approved') day.scheduleStatus = 'needs-review';
      await manager.update(DayPlanEntity, dayId, { version: day.version, scheduleStatus: day.scheduleStatus });
      if (scheduleTimingChanged) await appendScheduleActivity(manager, day, request.pinnedAt === null ? 'dose-unpinned' : 'dose-pinned', doseId);
      changed(day.patientId);
      return { ...await readDay(manager, day, patient), scheduleTimingChanged };
    });
  }
}
