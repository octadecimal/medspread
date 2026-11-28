import { In, type EntityManager } from 'typeorm';
import type { MyDayReminderTarget } from '@medspread/contracts';
import { DayPlanEntity } from '../days/day.entities';
import { clinicSettings, readApprovedSchedule } from '../days/days.service';
import type { PatientEntity } from '../patients/patient.entities';
import { effectiveMedicationWindow, iso, localDateAt, meetingOccurrences, minute } from '../scheduling/schedule-time';

export interface NotificationCandidate {
  id: string;
  kind: 'medication' | 'ready' | 'group' | 'closing';
  title: string;
  body: string;
  dueAt: number;
  expiresAt: number;
  claimUntil?: number;
  target?: MyDayReminderTarget;
}

const reminderText = {
  medication: 'Your next medication time is',
  group: 'Your event starts at',
  closing: 'Your medication window closes at',
};

const upcomingLead = 10 * minute;
const closingLead = 15 * minute;
const readyGrace = 2 * minute;

export const readyBody = (time: string) => `Your medication scheduled for ${time} is ready now.`;

export async function readNotificationCandidates(
  manager: EntityManager, patient: PatientEntity, now: number,
): Promise<NotificationCandidate[]> {
  if (patient.archivedAt) return [];
  const { timezone } = await clinicSettings(manager);
  const dates = [...new Set([localDateAt(now, timezone), localDateAt(now + closingLead, timezone)])];
  const days = await manager.findBy(DayPlanEntity, { patientId: patient.id, date: In(dates), scheduleStatus: 'approved' });
  const candidates = new Map<string, NotificationCandidate>();
  const clock = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
  const add = (kind: NotificationCandidate['kind'], key: string, dueAt: number, expiresAt: number,
    eventAt = expiresAt, target?: MyDayReminderTarget) => {
    if (now < dueAt || now >= expiresAt) return;
    const id = `${kind}:${key}:${eventAt}`;
    const existing = candidates.get(id);
    if (!existing || dueAt < existing.dueAt) {
      const time = clock.format(eventAt);
      const body = kind === 'ready' ? readyBody(time) : `${reminderText[kind]} ${time}.`;
      const candidate = { id, kind, title: 'Medspread', body, dueAt, expiresAt, ...(target && { target }) };
      // A revised window can extend delivery eligibility for the same scheduled dose.
      candidates.set(id, kind === 'ready' ? { ...candidate, claimUntil: eventAt + readyGrace } : candidate);
    }
  };

  for (const day of days) {
    const plan = await readApprovedSchedule(manager, day, patient, timezone);
    if (!plan) continue;
    const target = (itemId: string, scheduledAt: string) => ({ dayId: day.id, date: day.date, itemId, scheduledAt });
    for (const { id, medication, status, currentPlannedAt } of plan.obligations) {
      if (!currentPlannedAt || (status !== 'pending' && status !== 'delayed')) continue;
      const scheduledAt = Date.parse(currentPlannedAt);
      const window = effectiveMedicationWindow(plan, medication.rules.allowedWindows, scheduledAt);
      if (!window) continue;
      const dose = target(id, iso(scheduledAt));
      add('medication', id, scheduledAt - upcomingLead, scheduledAt, scheduledAt, dose);
      // A skipped end closes at the clock jump following the last valid millisecond.
      const closeAt = Math.ceil(window.end / 1000) * 1000;
      add('ready', id, scheduledAt, Math.min(scheduledAt + readyGrace, closeAt), scheduledAt, dose);
      add('closing', day.id, Math.max(window.start, closeAt - closingLead), closeAt);
    }
    for (const meeting of plan.meetings) {
      for (const { itemId, epochMilliseconds } of meetingOccurrences(plan, meeting)) {
        add('group', meeting.id, epochMilliseconds - upcomingLead, epochMilliseconds, epochMilliseconds, {
          ...target(itemId, iso(epochMilliseconds)),
          ...(itemId !== meeting.id && { meetingAssignmentId: meeting.id }),
        });
      }
    }
  }
  return [...candidates.values()];
}
