import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Patient, ScheduleDay } from '@medspread/contracts';
import { DataSource, type EntityManager, IsNull } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { DayPlanEntity } from '../days/day.entities';
import { baselineWindow, clinicSettings, DaysService, readDay } from '../days/days.service';
import { PatientEntity } from '../patients/patient.entities';
import { findPatient } from '../patients/patients.service';
import { ScheduleProposalEntity } from './schedule-proposal.entity';
import { dayBounds, localDateAt, minute, sameTimeZone, slotGrid, within } from './schedule-time';
import { SchedulingService } from './scheduling.service';

const checkEveryMs = minute;
const staffEditWaitMs = 10 * minute;
const retryMinutes = [5, 15, 60] as const;

type Work = { kind: 'create' } | { kind: 'generate'; dayId: string; version: number };
// `version` is the day's version when the attempt failed, or null when there was no day.
interface Retry { date: string; version: number | null; failures: number; after: number }

// The run plans a day only while its whole medication window is still ahead.
function planningCutoff(day: Pick<ScheduleDay, 'date' | 'timezone' | 'medicationWindow'>) {
  const [dayStart] = dayBounds(day);
  const opens = slotGrid(day).find(({ localTime }) => within(localTime, day.medicationWindow))?.time ?? dayStart;
  // A window that opens at midnight has no time ahead of it, so the start of the day counts as before it.
  return Math.max(opens, dayStart + 30 * minute);
}

// True while `date` is still today in the clinic's zone and the patient's window is still ahead.
async function stillAhead(
  manager: EntityManager, patient: Patient, date: string, day: DayPlanEntity | null,
) {
  const clinic = await clinicSettings(manager);
  if (localDateAt(Date.now(), clinic.timezone) !== date) return false;
  if (day && !sameTimeZone(day.timezone, clinic.timezone)) return false;
  const { medicationWindow } = day ?? await baselineWindow(manager, patient, date, clinic);
  return Date.now() < planningCutoff({ date, timezone: clinic.timezone, medicationWindow });
}

@Injectable()
export class AutomaticSchedules implements OnModuleDestroy {
  private readonly logger = new Logger(AutomaticSchedules.name);
  private readonly retries = new Map<string, Retry>();
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(DaysService) private readonly days: DaysService,
    @Inject(SchedulingService) private readonly scheduling: SchedulingService,
  ) {}

  start() {
    if (this.timer || this.stopped) return;
    void this.pass();
    this.timer = setInterval(() => { void this.pass(); }, checkEveryMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
  }

  /** Looks once for patients who still need today's schedule. A second call joins the pass already running. */
  pass() {
    this.running ??= this.scheduleToday()
      .catch((error: unknown) => { this.warn('The automatic schedule check failed.', error); })
      .finally(() => { this.running = null; });
    return this.running;
  }

  private async scheduleToday() {
    if (this.stopped) return;
    const { date, patients } = await onConnection(this.database, async () => {
      const { timezone } = await clinicSettings(this.database.manager);
      return {
        date: localDateAt(Date.now(), timezone),
        patients: await this.database.manager.find(PatientEntity, {
          select: { id: true }, where: { archivedAt: IsNull() }, order: { name: 'ASC', id: 'ASC' },
        }),
      };
    });
    // One patient at a time, so a staff request waits for at most one automatic solve.
    for (const { id } of patients) {
      if (this.stopped) return;
      await this.schedulePatient(id, date);
    }
  }

  private async schedulePatient(patientId: string, date: string) {
    let version: number | null = null;
    try {
      version = await this.dayVersion(patientId, date);
      const retry = this.retries.get(patientId);
      if (retry) {
        // A changed day is a new problem, so earlier failures no longer count.
        if (retry.date !== date || retry.version !== version) this.retries.delete(patientId);
        else if (Date.now() < retry.after) return;
      }
      let work = await this.findWork(patientId, date);
      if (work?.kind === 'create') {
        await this.days.create(patientId, date, { idempotencyKey: randomUUID() }, async (manager, patient) => {
          if (!await stillAhead(manager, patient, date, null)) {
            throw new ConflictException('This day can no longer be planned automatically.');
          }
        });
        work = await this.findWork(patientId, date);
      }
      if (work?.kind !== 'generate') return;
      const { dayId } = work;
      version = work.version;
      const { id: proposalId, result } = await this.scheduling.preview(dayId, {
        idempotencyKey: randomUUID(), expectedVersion: version,
      });
      if (result.status === 'search-limit') {
        this.postpone(patientId, date, version);
        this.logger.warn('An automatic schedule reached the search limit.');
        return;
      }
      if ((result.status === 'optimal' || result.status === 'feasible') && !result.unresolved.length) {
        await this.scheduling.apply(dayId, { idempotencyKey: randomUUID(), expectedVersion: version, proposalId }, 'automatic');
      }
      this.retries.delete(patientId);
    } catch (error) {
      // Someone else changed the record first. Their change stands, and the next pass looks again.
      if (error instanceof ConflictException) {
        this.retries.delete(patientId);
        return;
      }
      this.postpone(patientId, date, version);
      this.warn('An automatic schedule failed.', error);
    }
  }

  private dayVersion(patientId: string, date: string) {
    return onConnection(this.database, async () => {
      const day = await this.database.manager.findOne(DayPlanEntity, {
        select: { id: true, version: true }, where: { patientId, date },
      });
      return day?.version ?? null;
    });
  }

  private findWork(patientId: string, date: string): Promise<Work | null> {
    return onConnection(this.database, () => this.database.transaction(async (manager) => {
      const patient = await findPatient(manager, patientId);
      if (patient.archivedAt) return null;
      const day = await manager.findOneBy(DayPlanEntity, { patientId, date });
      if (day && day.scheduleStatus !== 'draft') return null;
      if (!await stillAhead(manager, patient, date, day)) return null;
      if (!day) return { kind: 'create' };

      const [recorded] = await manager.query(`
        SELECT 1 AS found FROM administration_event event
        JOIN dose_obligation dose ON dose.id = event.obligation_id
        JOIN day_medication med ON med.id = dose.day_medication_id
        WHERE med.day_id = ? LIMIT 1
      `, [day.id]) as unknown[];
      if (recorded) return null;
      // Wait for staff to finish, so the run doesn't cause a conflict under an open form.
      const [edit] = await manager.query(`
        SELECT MAX(recorded_at) AS recordedAt FROM patient_schedule_activity
        WHERE day_id = ? AND action <> 'schedule-generated'
      `, [day.id]) as { recordedAt: string | null }[];
      if (edit?.recordedAt && Date.now() < Date.parse(edit.recordedAt) + staffEditWaitMs) return null;
      // A stored proof for this version of the day still holds, including after a restart.
      const proposals = await manager.findBy(ScheduleProposalEntity, {
        dayId: day.id, scheduleFrom: IsNull(), administrationEventId: IsNull(),
      });
      if (proposals.some(({ overrides, result }) => !overrides && result.inputVersion === day.version
        && (result.status === 'infeasible' || result.status === 'context-required'))) return null;
      if ((await readDay(manager, day, patient)).needsRefresh) return null;
      return { kind: 'generate', dayId: day.id, version: day.version };
    }));
  }

  private postpone(patientId: string, date: string, version: number | null) {
    const previous = this.retries.get(patientId);
    const failures = previous?.date === date && previous.version === version ? previous.failures + 1 : 1;
    const wait = retryMinutes[Math.min(failures, retryMinutes.length) - 1]!;
    this.retries.set(patientId, { date, version, failures, after: Date.now() + wait * minute });
  }

  // Only the kind of error is logged, so no patient details reach the log.
  private warn(message: string, error: unknown) {
    this.logger.warn(`${message} ${error instanceof Error ? error.name : ''}`.trim());
  }
}
