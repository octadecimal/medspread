import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Temporal } from '@js-temporal/polyfill';
import type { ScheduleDay } from '@medspread/contracts';
import { DataSource, type EntityManager, IsNull } from 'typeorm';
import { AdministrationService } from '../administrations/administration.service';
import { readSeededClinic } from '../database/clinic-seed';
import { onConnection } from '../database/connection-queue';
import { DayPlanEntity } from '../days/day.entities';
import { clinicSettings, DaysService, readDay } from '../days/days.service';
import { PatientEntity } from '../patients/patient.entities';
import { findPatient } from '../patients/patients.service';
import { ScheduleProposalEntity } from './schedule-proposal.entity';
import { DEMO_MODE, recordDemoDoses } from './demo-mode';
import { dayBounds, iso, localDateAt, minute, sameTimeZone, slotGrid, within } from './schedule-time';
import { SchedulingService } from './scheduling.service';

const checkEveryMs = minute;
const staffEditWaitMs = 10 * minute;
const retryMinutes = [5, 15, 60] as const;

type Work = { kind: 'create'; patientVersion: number }
  | { kind: 'generate'; dayId: string; version: number; scheduleFrom: string | null };
// `version` is the day's version when the attempt failed, or null when there was no day.
interface Retry { date: string; version: number | null; failures: number; after: number }

type PlannedDay = Pick<ScheduleDay, 'date' | 'timezone' | 'medicationWindow'>;

// A schedule made before the medication window opens can't start late, so it covers the whole day.
function planningCutoff(day: PlannedDay) {
  const [dayStart] = dayBounds(day);
  const opens = slotGrid(day).find(({ localTime }) => within(localTime, day.medicationWindow))?.time ?? dayStart;
  // A window that opens at midnight has no time ahead of it, so the start of the day counts as before it.
  return Math.max(opens, dayStart + 30 * minute);
}

// Where a schedule made now starts: null plans the whole day. A patient who had a schedule the day
// before was already in the clinic, so morning doses stay planned for staff to record. Demo mode's
// seeded patients count as already in the clinic.
function scheduleStart(day: PlannedDay, alreadyHere: boolean, now: number) {
  if (alreadyHere || now < planningCutoff(day)) return null;
  const rounded = Math.ceil(now / minute) * minute;
  return iso(rounded < dayBounds(day)[1] ? rounded : now);
}

// The clinic's zone, while `date` is still today there and matches any saved day.
async function zoneOfToday(manager: EntityManager, date: string, day: DayPlanEntity | null, now: number) {
  const { timezone } = await clinicSettings(manager);
  if (localDateAt(now, timezone) !== date) return null;
  return !day || sameTimeZone(day.timezone, timezone) ? timezone : null;
}

@Injectable()
export class AutomaticSchedules implements OnModuleDestroy {
  private readonly logger = new Logger(AutomaticSchedules.name);
  private readonly retries = new Map<string, Retry>();
  // Ongoing settings have no saved time, so this is when the run first saw each patient's version.
  private readonly firstSeen = new Map<string, { version: number; at: number }>();
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    @Inject(DataSource) private readonly database: DataSource,
    @Inject(DaysService) private readonly days: DaysService,
    @Inject(SchedulingService) private readonly scheduling: SchedulingService,
    @Inject(AdministrationService) private readonly administration: AdministrationService,
    @Inject(DEMO_MODE) private readonly demoMode: boolean,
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
      if (this.demoMode) await this.recordDemo(id, date);
    }
  }

  private async recordDemo(patientId: string, date: string) {
    try {
      await recordDemoDoses(this.database, this.administration, patientId, date);
    } catch (error) {
      this.warn('Demo doses could not be recorded.', error);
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
        const { patientVersion } = work;
        await this.days.create(patientId, date, { idempotencyKey: randomUUID() }, async (manager, patient) => {
          if (patient.version !== patientVersion || !await zoneOfToday(manager, date, null, Date.now())) {
            throw new ConflictException('This day can no longer be planned automatically.');
          }
        });
        work = await this.findWork(patientId, date);
      }
      if (work?.kind !== 'generate') return;
      const { dayId, scheduleFrom } = work;
      version = work.version;
      const { id: proposalId, result } = await this.scheduling.preview(dayId, {
        idempotencyKey: randomUUID(), expectedVersion: version, ...(scheduleFrom && { scheduleFrom }),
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
      // One reading, so midnight can't fall between the date check and the start.
      const now = Date.now();
      let seen = this.firstSeen.get(patientId);
      if (seen?.version !== patient.version) {
        seen = { version: patient.version, at: now };
        this.firstSeen.set(patientId, seen);
      }
      const day = await manager.findOneBy(DayPlanEntity, { patientId, date });
      if (day && day.scheduleStatus !== 'draft') return null;
      const timezone = await zoneOfToday(manager, date, day, now);
      if (!timezone) return null;
      const yesterday = await manager.findOne(DayPlanEntity, {
        select: { id: true, scheduleStatus: true },
        where: { patientId, date: Temporal.PlainDate.from(date).subtract({ days: 1 }).toString() },
      });
      const alreadyHere = Boolean(yesterday && yesterday.scheduleStatus !== 'draft')
        || (this.demoMode && Boolean((await readSeededClinic(manager))?.patientIds.has(patientId)));
      // A new arrival's medications may still be going in, so wait for the changes to stop.
      if (!alreadyHere && now < seen.at + staffEditWaitMs) return null;
      if (day && await this.blocked(manager, day.id, now)) return null;
      if (!day) return { kind: 'create', patientVersion: patient.version };

      const { medicationWindow } = day;
      const scheduleFrom = scheduleStart({ date, timezone, medicationWindow }, alreadyHere, now);
      // A stored proof for this version of the day still holds, including after a restart. A later
      // start only leaves less time, so it covers the same start or an earlier one and no other.
      const proposals = await manager.findBy(ScheduleProposalEntity, { dayId: day.id, administrationEventId: IsNull() });
      if (proposals.some((proof) => !proof.overrides && proof.result.inputVersion === day.version
        && (proof.result.status === 'infeasible' || proof.result.status === 'context-required')
        && (proof.scheduleFrom === null
          || (scheduleFrom !== null && Date.parse(proof.scheduleFrom) <= Date.parse(scheduleFrom))))) return null;
      if ((await readDay(manager, day, patient)).needsRefresh) return null;
      return { kind: 'generate', dayId: day.id, version: day.version, scheduleFrom };
    }));
  }

  // A recorded outcome leaves the day to staff. A recent staff edit is waited out.
  private async blocked(manager: EntityManager, dayId: string, now: number) {
    const [recorded] = await manager.query(`
      SELECT 1 AS found FROM administration_event event
      JOIN dose_obligation dose ON dose.id = event.obligation_id
      JOIN day_medication med ON med.id = dose.day_medication_id
      WHERE med.day_id = ? LIMIT 1
    `, [dayId]) as unknown[];
    if (recorded) return true;
    // Wait for staff to finish, so the run doesn't cause a conflict under an open form.
    const [edit] = await manager.query(`
      SELECT MAX(recorded_at) AS recordedAt FROM patient_schedule_activity
      WHERE day_id = ? AND action <> 'schedule-generated'
    `, [dayId]) as { recordedAt: string | null }[];
    return Boolean(edit?.recordedAt && now < Date.parse(edit.recordedAt) + staffEditWaitMs);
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
