import { ConflictException } from '@nestjs/common';
import { type EntityManager, MoreThanOrEqual } from 'typeorm';
import { DayPlanEntity } from '../days/day.entities';
import { PatientEntity } from '../patients/patient.entities';
import { localDateAt, sameTimeZone } from '../scheduling/schedule-time';

// Staff have used a plan once it has an entry of theirs, a dose outcome or group attendance, or once
// another day's dose was received on its date. Attendance adds no entry and leaves the version alone.
// Plans older than the activity log have no entries, so what staff leave on the day counts too.
async function used(manager: EntityManager, dayId: string) {
  const [row] = await manager.query(`
    SELECT day.schedule_status = 'needs-review' OR day.window_source = 'day' OR (
      day.schedule_status = 'approved' AND NOT EXISTS (
        SELECT 1 FROM patient_schedule_activity WHERE day_id = day.id AND action = 'schedule-generated'
      )
    ) OR EXISTS (
      SELECT 1 FROM day_medication WHERE day_id = day.id AND overridden
    ) OR EXISTS (
      SELECT 1 FROM day_meeting WHERE day_id = day.id AND overridden
    ) OR EXISTS (
      SELECT 1 FROM dose_obligation dose JOIN day_medication med ON med.id = dose.day_medication_id
      WHERE med.day_id = day.id AND dose.pinned_at IS NOT NULL
    ) OR EXISTS (
      SELECT 1 FROM patient_schedule_activity WHERE day_id = day.id AND action <> 'schedule-generated'
    ) OR EXISTS (
      SELECT 1 FROM administration_event event
      JOIN dose_obligation dose ON dose.id = event.obligation_id
      JOIN day_medication med ON med.id = dose.day_medication_id
      JOIN day_plan owner ON owner.id = med.day_id
      WHERE owner.id = day.id OR (owner.patient_id = day.patient_id AND event.receiving_date = day.date)
    ) OR EXISTS (
      SELECT 1 FROM group_attendance attendance
      JOIN day_meeting meeting ON meeting.id = attendance.assignment_id
      WHERE meeting.day_id = day.id
    ) AS used
    FROM day_plan day WHERE day.id = ?
  `, [dayId]) as { used: number }[];
  return Boolean(row?.used);
}

/**
 * Returns the untouched plans of a timezone change to not generated, so the automatic run plans them
 * again. Changes nothing and throws if any other current plan is in another zone. Call it in the
 * transaction that saves the new zone.
 */
export async function moveClinicPlans(manager: EntityManager, previous: string, next: string) {
  const now = Date.now();
  const nextToday = localDateAt(now, next);
  const [earliest] = [localDateAt(now, previous), nextToday].sort();
  const days = await manager.createQueryBuilder(DayPlanEntity, 'day')
    .innerJoin(PatientEntity, 'patient', 'patient.id = day.patientId AND patient.archivedAt IS NULL')
    .where({ date: MoreThanOrEqual(earliest!) })
    .getMany();

  const untouched: DayPlanEntity[] = [];
  const blocking = new Set<string>();
  for (const day of days) {
    if (sameTimeZone(day.timezone, next)) continue;
    if (await used(manager, day.id)) blocking.add(day.patientId);
    // A date that has passed in the new zone stays as it is.
    else if (day.date >= nextToday) untouched.push(day);
  }
  if (blocking.size) {
    const who = blocking.size === 1 ? '1 patient has a plan' : `${blocking.size} patients have plans`;
    throw new ConflictException(`The time zone cannot change because ${who} that staff have used. `
      + 'Change it once those plans are in the past in both time zones.');
  }

  for (const day of untouched) {
    await manager.query(`
      UPDATE dose_obligation SET original_scheduled_at = NULL, current_planned_at = NULL
      WHERE day_medication_id IN (SELECT id FROM day_medication WHERE day_id = ?)
    `, [day.id]);
    // The raised version makes a preview or a form opened before the change fail.
    await manager.update(DayPlanEntity, day.id, {
      timezone: next, scheduleStatus: 'draft', scheduleFrom: null, version: day.version + 1,
    });
  }
}
