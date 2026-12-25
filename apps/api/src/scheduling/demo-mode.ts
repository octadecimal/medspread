import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { type DataSource, type EntityManager, IsNull } from 'typeorm';
import type { AdministrationService } from '../administrations/administration.service';
import { readSeededClinic } from '../database/clinic-seed';
import { onConnection } from '../database/connection-queue';
import { DayMedicationEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { clinicSettings } from '../days/days.service';
import { myDayChanges } from '../days/my-day-changes';
import { PatientEntity } from '../patients/patient.entities';
import { localDateAt } from './schedule-time';

/** True when MEDSPREAD_DEMO_MODE=1. The app refuses to start with it outside local testing mode. */
export const DEMO_MODE = Symbol('DEMO_MODE');
const RECORDER_NAME = 'Demo Recorder (fictional)';

/**
 * Records a seeded patient's due doses as given at their planned time, for today and the previous clinic day.
 * Only patients in the Seed clinic receipt are touched.
 */
export async function recordDemoDoses(database: DataSource, administration: AdministrationService, patientId: string) {
  const recorded = await onConnection(database, () => database.transaction(async (manager) => {
    const seeded = await readSeededClinic(manager);
    if (!seeded?.patientIds.has(patientId)
      || !await manager.existsBy(PatientEntity, { id: patientId, archivedAt: IsNull() })) return false;
    // Read here, not at the start of the pass: midnight or a timezone change may have happened since.
    const now = Date.now();
    const today = localDateAt(now, (await clinicSettings(manager)).timezone);
    let changed = false;
    for (const date of [Temporal.PlainDate.from(today).subtract({ days: 1 }).toString(), today]) {
      // The seed leaves the late-wake patient's first day for someone to adjust.
      if (patientId === seeded.lateWakeId && date === seeded.date) continue;
      const day = await manager.findOneBy(DayPlanEntity, { patientId, date });
      if (day?.scheduleStatus !== 'approved') continue;
      changed = await recordDay(manager, administration, day, now) || changed;
    }
    return changed;
  }));
  if (recorded) myDayChanges(database).next({ patientId });
}

async function dueDoses(manager: EntityManager, dayId: string, now: number) {
  const medications = await manager.findBy(DayMedicationEntity, { dayId });
  const doses: { id: string; plannedAt: string; at: number }[] = [];
  for (const { id: dayMedicationId } of medications) {
    // Only pending doses: a delayed dose or a recorded outcome stays as staff left it.
    for (const { id, currentPlannedAt } of await manager.findBy(DoseObligationEntity, { dayMedicationId, status: 'pending' })) {
      const at = currentPlannedAt === null ? NaN : Date.parse(currentPlannedAt);
      if (at <= now) doses.push({ id, plannedAt: currentPlannedAt!, at });
    }
  }
  return doses.toSorted((a, b) => a.at - b.at);
}

async function recordDay(manager: EntityManager, administration: AdministrationService, day: DayPlanEntity, now: number) {
  const doses = await dueDoses(manager, day.id, now);
  if (!doses.length) return false;
  let version = day.version;
  for (const { id, plannedAt } of doses) {
    ({ ownerDayVersion: version } = await administration.appendInTransaction(manager, id, {
      idempotencyKey: randomUUID(), expectedVersion: version,
      status: 'given', occurredAt: plannedAt, staffDisplayName: RECORDER_NAME, reason: '',
    }, () => undefined, undefined, plannedAt));
  }
  // Every dose was given when planned, so nothing needs to move.
  await manager.update(DayPlanEntity, day.id, { scheduleStatus: 'approved' });
  return true;
}
