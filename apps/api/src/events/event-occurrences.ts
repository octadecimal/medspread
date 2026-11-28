import { Temporal } from '@js-temporal/polyfill';
import { eventOccurrenceOn, type AssignedMeeting } from '@medspread/contracts';
import { type EntityManager, LessThanOrEqual } from 'typeorm';
import { MeetingEntity } from '../catalog/catalog.entities';
import { ScheduledEventEntity, ScheduledEventExceptionEntity, ScheduledEventRevisionEntity } from './event.entities';

export function catalogMeetings(manager: EntityManager) {
  return manager.createQueryBuilder(MeetingEntity, 'meeting')
    .leftJoin(ScheduledEventEntity, 'custom', 'custom.id = meeting.id')
    .where('custom.id IS NULL');
}

export async function customOccurrences(
  manager: EntityManager, patientId: string, date: string,
): Promise<AssignedMeeting[]> {
  const revisions = await manager.find(ScheduledEventRevisionEntity, {
    where: { effectiveDate: LessThanOrEqual(date) }, order: { version: 'DESC' },
  });
  if (!revisions.length) return [];
  const exceptions = new Map((await manager.findBy(ScheduledEventExceptionEntity, { date })).map((row) => [row.eventId, row]));
  const weekday = Temporal.PlainDate.from(date).dayOfWeek;
  return [...Map.groupBy(revisions, (row) => row.eventId)].flatMap(([eventId, [revision]]) => {
    const occurrence = eventOccurrenceOn(revision?.definition, exceptions.get(eventId), date, weekday);
    if (!occurrence) return [];
    const { audience, ...rules } = occurrence;
    return audience.kind === 'clinic' || audience.patientIds.includes(patientId)
      ? [{ meetingId: eventId, customEventId: eventId, rules }] : [];
  });
}
