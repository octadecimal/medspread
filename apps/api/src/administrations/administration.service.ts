import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  AdministrationDayRevision, AdministrationEvent, AdministrationHistory, AdministrationResult,
  CorrectAdministrationInput, RecordAdministrationInput, RevisionConflict, ScheduleDay,
} from '@medspread/contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { checkVersion, idempotentWrite, versionConflict } from '../database/versioned-write';
import { DayMedicationEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { baselineWindow, clinicSettings, findDay, inheritedMeetings, readScheduleDay, reconcileObligations } from '../days/days.service';
import { findPatient, patientRegimen, requireActivePatient } from '../patients/patients.service';
import { outstanding } from '../scheduling/schedule-context';
import { iso, localDateAt } from '../scheduling/schedule-time';
import { AdministrationDiscrepancyEntity, AdministrationEventEntity } from './administration.entities';
import { readGivenDosesOnDate, readHandoffCorrections } from './administration.reads';
import { discrepancy, givenDiscrepancies, ledgerAnchors } from './administration.rules';
import { badFields } from '../validation';

export const ALLOW_FUTURE_ADMINISTRATIONS = Symbol('ALLOW_FUTURE_ADMINISTRATIONS');

async function loadDose(manager: EntityManager, id: string) {
  const dose = await manager.findOneBy(DoseObligationEntity, { id });
  if (!dose) throw new NotFoundException('Dose obligation not found.');
  const assignment = await manager.findOneByOrFail(DayMedicationEntity, { id: dose.dayMedicationId });
  const owner = await findDay(manager, { id: assignment.dayId });
  return { dose, assignment, owner };
}

function eventDto(row: AdministrationEventEntity, discrepancies: AdministrationEvent['discrepancies']): AdministrationEvent {
  const { id, obligationId, kind, status, occurredAt, receivingDate, plannedAt, recordedAt, staffDisplayName, reason, supersedesEventId } = row;
  return { id, obligationId, kind, status, occurredAt, receivingDate, plannedAt, recordedAt, staffDisplayName, reason, supersedesEventId,
    discrepancies };
}

function crossDates(owner: DayPlanEntity, plannedAt: string | null, ...receiving: (string | null | undefined)[]) {
  const plannedDate = plannedAt === null ? null : localDateAt(Date.parse(plannedAt), owner.timezone);
  return [...new Set([plannedDate, ...receiving])].flatMap((date) => date && date !== owner.date ? [date] : []).sort();
}

function receivingRevisions(dates: string[], days: DayPlanEntity[]): AdministrationDayRevision[] {
  return dates.map((date) => ({ date, version: days.find((day) => day.date === date)?.version ?? null }));
}

async function readReceiving(
  manager: EntityManager, owner: DayPlanEntity, days: DayPlanEntity[], date: string,
): Promise<ScheduleDay> {
  const current = days.find((day) => day.date === date);
  if (current) return readScheduleDay(manager, current);
  const patient = await findPatient(manager, owner.patientId);
  const clinic = await clinicSettings(manager);
  // Use the same effective settings a new patient day would inherit.
  const { medicationWindow } = await baselineWindow(manager, patient, date, clinic);
  return {
    id: date, date, version: 0, timezone: owner.timezone, medicationWindow,
    medications: (await patientRegimen(manager, patient.id, date)).map((med) => ({
      ...med, id: med.medicationId, source: 'patient',
    })),
    meetings: (await inheritedMeetings(manager, patient, date)).map((meeting) => ({
      ...meeting, id: meeting.meetingId, source: 'patient',
    })),
    obligations: [],
  };
}

@Injectable()
export class AdministrationService {
  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(ALLOW_FUTURE_ADMINISTRATIONS) private readonly allowFutureAdministrations: boolean,
  ) {}

  handoffCorrections(since: string) {
    const now = new Date().toISOString();
    if (since > now) badFields([{ field: 'since', message: 'Shift start must be at or before the current time.' }]);
    return onConnection(this.database, () => readHandoffCorrections(this.database.manager, since, now));
  }

  history(id: string): Promise<AdministrationHistory> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const { dose, owner } = await loadDose(manager, id);
      const rows = await manager.find(AdministrationEventEntity, { where: { obligationId: id }, order: { sequence: 'ASC' } });
      const rules = await manager.createQueryBuilder(AdministrationDiscrepancyEntity, 'issue')
        .innerJoin(AdministrationEventEntity, 'event', 'event.id = issue.event_id')
        .where('event.obligation_id = :id', { id }).orderBy('issue.ruleId', 'ASC').getMany();
      const byEvent = Map.groupBy(rules, ({ eventId }) => eventId);
      const head = rows.at(-1);
      const { patientId, date, timezone, version } = owner;
      const dates = crossDates(owner, dose.currentPlannedAt, head?.receivingDate);
      const days = dates.length ? await manager.findBy(DayPlanEntity, dates.map((receivingDate) => ({ patientId, date: receivingDate }))) : [];
      return {
        ownerDay: { id: owner.id, patientId, date, timezone, version },
        obligation: dose, latestEventId: head?.id ?? null,
        effectiveEventId: head && head.status === dose.status ? head.id : null,
        receivingDays: receivingRevisions(dates, days),
        events: rows.map((row) => eventDto(row, (byEvent.get(row.id) ?? []).map(({ ruleId }) => discrepancy(ruleId)))),
      };
    });
  }

  record(id: string, input: RecordAdministrationInput) {
    return idempotentWrite(this.database, 'administration:record:' + id, input,
      (manager, changed) => this.appendInTransaction(manager, id, input, changed));
  }

  correct(id: string, input: CorrectAdministrationInput) {
    return idempotentWrite(this.database, 'administration:correct:' + id, input, async (manager, changed) => {
      const event = await manager.findOneBy(AdministrationEventEntity, { id });
      if (!event) throw new NotFoundException('Administration event not found.');
      return this.appendInTransaction(manager, event.obligationId, input, changed, event.id);
    });
  }

  async appendInTransaction(
    manager: EntityManager, id: string, input: RecordAdministrationInput | CorrectAdministrationInput,
    changed: (patientId: string) => void, correctsId?: string, recordedAt?: string,
  ): Promise<AdministrationResult> {
    const { dose, assignment, owner } = await loadDose(manager, id);
    requireActivePatient(await findPatient(manager, owner.patientId));
    checkVersion(owner.version, input.expectedVersion);
    const head = await manager.findOne(AdministrationEventEntity, { where: { obligationId: id }, order: { sequence: 'DESC' } });
    if (correctsId && correctsId !== head?.id) {
      versionConflict(owner.version, 'This event has been superseded. Reload the dose history before correcting it.', 'event-superseded');
    }
    const status = input.status;
    const cancelled = dose.status === 'cancelled';
    const opensDose = status === 'pending' || status === 'delayed';
    if (cancelled && (!input.acknowledgeCancellation || opensDose || (!correctsId && head !== null))) {
      versionConflict(owner.version, 'A cancelled dose needs an explicit retrospective outcome and acknowledgement. Correct its latest event if present.',
        'invalid-dose-transition');
    }
    if (!cancelled && !correctsId && (!outstanding(dose) || status === 'pending' || status === dose.status)) {
      versionConflict(owner.version, 'Use a correction to revise an existing outcome.', 'invalid-dose-transition');
    }

    const occurredAt = input.occurredAt ?? null;
    const time = occurredAt === null ? null : Date.parse(occurredAt);
    if (time !== null && time > Date.now() && !this.allowFutureAdministrations) {
      badFields([{ field: 'occurredAt', message: 'An actual administration cannot be in the future.' }]);
    }
    const date = time === null ? null : localDateAt(time, owner.timezone);
    const dates = crossDates(owner, dose.currentPlannedAt, head?.receivingDate, date);
    const affectedDays = dates.length ? await manager.findBy(DayPlanEntity, dates.map((date) => ({ patientId: owner.patientId, date }))) : [];
    const receivingDays = receivingRevisions(dates, affectedDays);
    const expected = input.expectedReceivingDays ?? [];
    if (expected.length !== dates.length || receivingDays.some((day) =>
      !expected.some(({ date, version }) => date === day.date && version === day.version))) {
      throw new ConflictException({
        statusCode: 409, message: 'Review the current receiving-day revisions before recording this outcome.',
        code: 'administration-context-changed', currentVersion: owner.version, receivingDays,
      } satisfies RevisionConflict);
    }

    let discrepancies: AdministrationEvent['discrepancies'] = [];
    if (time !== null && date !== null) {
      const ownerSchedule = await readScheduleDay(manager, owner);
      const receiving = date === owner.date ? ownerSchedule : await readReceiving(manager, owner, affectedDays, date);
      const anchors = ledgerAnchors(receiving, await readGivenDosesOnDate(manager, owner.patientId, date), id);
      discrepancies = givenDiscrepancies({ day: ownerSchedule, dose }, time, receiving, anchors);
    }

    const event = manager.create(AdministrationEventEntity, {
      id: randomUUID(), obligationId: id, sequence: (head?.sequence ?? 0) + 1, kind: correctsId ? 'correction' : 'recorded',
      status, occurredAt, receivingDate: date, plannedAt: dose.currentPlannedAt, recordedAt: recordedAt ?? iso(Date.now()),
      staffDisplayName: input.staffDisplayName ?? '', reason: input.reason || null, supersedesEventId: head?.id ?? null,
      correctionMedicationName: dose.medication.rules.name,
      correctionStrengthForm: dose.medication.rules.strengthForm,
    });
    await manager.insert(AdministrationEventEntity, event);
    if (discrepancies.length) await manager.insert(AdministrationDiscrepancyEntity,
      discrepancies.map(({ ruleId }) => ({ eventId: event.id, ruleId })));

    // A corrected outcome cannot reopen an obligation when the medication was removed from the day.
    const remainsCancelled = opensDose && assignment.rules === null;
    dose.status = remainsCancelled ? 'cancelled' : status;
    dose.cancellationReason = remainsCancelled ? 'Medication removed from the day.' : null;
    if (outstanding(dose) && assignment.rules) {
      dose.medication = { medicationId: assignment.medicationId, rules: assignment.rules, regimenStartAt: assignment.regimenStartAt };
    }
    await manager.save(DoseObligationEntity, dose);
    await reconcileObligations(manager, owner, assignment, assignment.rules ? {
      medicationId: assignment.medicationId, rules: assignment.rules, regimenStartAt: assignment.regimenStartAt,
    } : null, input.confirmPinnedCancellation ?? false, true);
    Object.assign(dose, await manager.findOneByOrFail(DoseObligationEntity, { id }));

    const sameActual = status === 'given' && head?.status === 'given' && head.occurredAt !== null
      && time === Date.parse(head.occurredAt);
    await manager.update(DayPlanEntity, owner.id, { version: owner.version + 1,
      scheduleStatus: owner.scheduleStatus === 'approved' && !sameActual ? 'needs-review' : owner.scheduleStatus });
    changed(owner.patientId);
    return {
      event: eventDto(event, discrepancies), obligation: dose, ownerDayVersion: owner.version + 1,
      scheduleStatusBeforeRecord: owner.scheduleStatus,
    };
  }
}
