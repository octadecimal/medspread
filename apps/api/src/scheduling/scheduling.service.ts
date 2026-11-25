import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  ScheduleApplyInput, ScheduleInput, SchedulePinInput, SchedulePreviewInput, ScheduleProposal,
} from '@medspread/contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { checkVersion, idempotentWrite, readReceipt, versionConflict } from '../database/versioned-write';
import { DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { findDay, readDay, readScheduleDay } from '../days/days.service';
import { findPatient, requireActivePatient } from '../patients/patients.service';
import { badFields } from '../validation';
import { runScheduler } from './run-scheduler';
import { ScheduleActuals } from './schedule-actuals';
import { compareId, outstanding, selectedDoses } from './schedule-context';
import { ScheduleProposalEntity } from './schedule-proposal.entity';
import { buildCalendar, iso, within } from './schedule-time';

function contextFingerprint({ day, actualAdministrations }: ScheduleInput) {
  return createHash('sha256').update(JSON.stringify([day, actualAdministrations])).digest('hex');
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
    const input: ScheduleInput = {
      day: await readScheduleDay(manager, day),
      neighbors: [],
      actualAdministrations: (await this.actuals.read(manager, day.patientId, day.id))
        .toSorted((a, b) => compareId(a.obligationId, b.obligationId)),
      now: null,
    };
    return { day, patient, input, fingerprint: contextFingerprint(input) };
  }

  async preview(dayId: string, request: SchedulePreviewInput): Promise<ScheduleProposal> {
    const route = 'schedule:preview:' + dayId;
    const initial = await onConnection(this.database, () => this.database.transaction(async (manager) => {
      const receipt = await readReceipt<ScheduleProposal>(manager, route, request);
      if (receipt) return { receipt };
      return { context: await this.snapshot(manager, dayId, request.expectedVersion) };
    }));
    if (initial.receipt) return initial.receipt;
    const { input, fingerprint } = initial.context!;
    const solving = this.workerTail.then(() => runScheduler(input));
    this.workerTail = solving.catch(() => undefined);
    const computed = await solving;
    return idempotentWrite(this.database, route, request, async (manager) => {
      const current = await this.snapshot(manager, dayId, request.expectedVersion);
      if (current.fingerprint !== fingerprint) {
        versionConflict(current.day.version, 'Scheduling context changed during the preview. Generate a new proposal.', 'schedule-context-changed');
      }
      const proposal = { id: randomUUID(), dayId, createdAt: iso(Date.now()), contextFingerprint: fingerprint, ...computed };
      await manager.insert(ScheduleProposalEntity, proposal);
      return proposalData(proposal);
    });
  }

  apply(dayId: string, request: ScheduleApplyInput) {
    return idempotentWrite(this.database, 'schedule:apply:' + dayId, request, async (manager) => {
      const { day, patient, input, fingerprint } = await this.snapshot(manager, dayId, request.expectedVersion);
      const proposal = await manager.findOneBy(ScheduleProposalEntity, { id: request.proposalId, dayId });
      if (!proposal) throw new NotFoundException('Schedule proposal not found on this day.');
      const { result } = proposal;
      if (proposal.contextFingerprint !== fingerprint || result.inputVersion !== day.version) {
        versionConflict(day.version, 'Scheduling context changed. Generate a new proposal.', 'schedule-context-changed');
      }
      if (result.status !== 'optimal' && result.status !== 'feasible') {
        versionConflict(day.version, 'Only a complete feasible schedule can be approved.', 'schedule-incomplete');
      }
      const expected = new Set(selectedDoses(input).map(({ dose }) => dose.id));
      for (const { obligationId, ownerDayId } of result.assignments) {
        if (ownerDayId !== day.id || !expected.delete(obligationId)) {
          versionConflict(day.version, 'A dose is no longer eligible for this proposal. Generate a new proposal.', 'schedule-context-changed');
        }
      }
      if (expected.size || result.unresolved.length) {
        versionConflict(day.version, 'The outstanding obligations changed. Generate a new proposal.', 'schedule-context-changed');
      }
      const doses = new Map(input.day.obligations.map((dose) => [dose.id, dose]));
      const updates: DoseObligationEntity[] = [];
      for (const assignment of result.assignments) {
        const dose = doses.get(assignment.obligationId)!;
        dose.originalScheduledAt ??= assignment.scheduledAt;
        dose.currentPlannedAt = assignment.scheduledAt;
        updates.push(dose);
      }
      if (updates.length) await manager.save(DoseObligationEntity, updates, { chunk: 100 });
      day.version += 1;
      day.scheduleStatus = 'approved';
      await manager.update(DayPlanEntity, day.id, {
        version: day.version, scheduleStatus: day.scheduleStatus,
      });
      return readDay(manager, day, patient);
    });
  }

  pin(dayId: string, doseId: string, request: SchedulePinInput) {
    return idempotentWrite(this.database, 'schedule:pin:' + dayId + ':' + doseId, request, async (manager) => {
      const { day, patient, input } = await this.snapshot(manager, dayId, request.expectedVersion);
      const dose = input.day.obligations.find(({ id }) => id === doseId);
      if (!dose) throw new NotFoundException('Dose obligation not found on this day.');
      if (!outstanding(dose)) versionConflict(day.version, 'Only outstanding doses can be pinned or unpinned.');
      if (request.pinnedAt !== null) {
        const calendar = buildCalendar(input);
        const slot = calendar.available.find(({ time }) => time === Date.parse(request.pinnedAt!));
        const windows = dose.medication.rules.allowedWindows;
        if (!slot || calendar.meetingGaps.length || (windows.length && !windows.some((window) => within(slot.localTime, window)))) {
          badFields([{ field: 'pinnedAt', message: 'Use an available half-hour instant inside the medication windows.' }]);
        }
      }
      await manager.update(DoseObligationEntity, doseId, { pinnedAt: request.pinnedAt });
      day.version += 1;
      if (day.scheduleStatus === 'approved') day.scheduleStatus = 'needs-review';
      await manager.update(DayPlanEntity, dayId, { version: day.version, scheduleStatus: day.scheduleStatus });
      return readDay(manager, day, patient);
    });
  }
}
