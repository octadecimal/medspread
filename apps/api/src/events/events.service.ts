import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  eventOccurrenceOn, eventRevisionOn, type CreateScheduledEvent, type EditScheduledEvent, type EventAudience,
  type EventDefinition, type ScheduledEvent,
} from '@medspread/contracts';
import { DataSource, In, IsNull, type EntityManager } from 'typeorm';
import { MeetingEntity } from '../catalog/catalog.entities';
import { onConnection } from '../database/connection-queue';
import { checkVersion, idempotentWrite } from '../database/versioned-write';
import { PatientEntity } from '../patients/patient.entities';
import { badFields } from '../validation';
import { ScheduledEventEntity, ScheduledEventExceptionEntity, ScheduledEventRevisionEntity } from './event.entities';

async function readEvents(manager: EntityManager, id?: string): Promise<ScheduledEvent[]> {
  const events = await manager.find(ScheduledEventEntity, { where: id ? { id } : {}, order: { id: 'ASC' } });
  if (!events.length) return [];
  const where = id ? { eventId: id } : {};
  const revisions = Map.groupBy(await manager.find(ScheduledEventRevisionEntity, {
    where, order: { effectiveDate: 'ASC', version: 'ASC' },
  }), ({ eventId }) => eventId);
  const exceptions = Map.groupBy(await manager.find(ScheduledEventExceptionEntity, {
    where, order: { date: 'ASC' },
  }), ({ eventId }) => eventId);
  return events.map((event) => ({
    ...event,
    revisions: (revisions.get(event.id) ?? []).map(({ version, effectiveDate, definition }) => ({ version, effectiveDate, definition })),
    exceptions: (exceptions.get(event.id) ?? []).map(({ date, version, occurrence }) => ({ date, version, occurrence })),
  }));
}

async function findEvent(manager: EntityManager, id: string) {
  const [event] = await readEvents(manager, id);
  if (!event) throw new NotFoundException('Scheduled event not found.');
  return event;
}

function startDate(definition: EventDefinition) {
  const { schedule } = definition;
  return schedule.kind === 'once' ? schedule.date : schedule.startDate;
}

async function validateAudience(manager: EntityManager, audience: EventAudience | undefined, prior: EventAudience | undefined, field: string) {
  if (audience?.kind !== 'patients') return;
  const rows = await manager.findBy(PatientEntity, { id: In(audience.patientIds) });
  const retained = prior?.kind === 'patients' ? new Set(prior.patientIds) : new Set<string>();
  const byId = new Map(rows.map((patient) => [patient.id, patient]));
  const errors = audience.patientIds.flatMap((id) => {
    const patient = byId.get(id);
    return !patient || (patient.archivedAt && !retained.has(id))
      ? [{ field, message: patient ? 'Choose active patients for new assignments.' : 'A selected patient does not exist.' }] : [];
  });
  if (errors.length) badFields(errors);
}

function occurrenceOn(event: ScheduledEvent, date: string) {
  return eventOccurrenceOn(eventRevisionOn(event.revisions, date)?.definition,
    event.exceptions.find((exception) => exception.date === date), date, Temporal.PlainDate.from(date).dayOfWeek);
}

function audiencesFrom(event: ScheduledEvent, date: string) {
  const dates = [...new Set([date, ...event.revisions.filter((row) => row.effectiveDate > date).map((row) => row.effectiveDate)])];
  const audiences = dates.flatMap((boundary) => {
    const definition = eventRevisionOn(event.revisions, boundary)?.definition;
    return definition ? [definition.audience] : [];
  });
  for (const exception of event.exceptions) {
    if (exception.date < date) continue;
    const occurrence = occurrenceOn(event, exception.date);
    if (occurrence) audiences.push(occurrence.audience);
  }
  return audiences;
}

async function signalAudiences(manager: EntityManager, audiences: (EventAudience | undefined)[], changed: (id: string) => void) {
  const all = audiences.some((audience) => audience?.kind === 'clinic');
  const ids = new Set(audiences.flatMap((audience) => audience?.kind === 'patients' ? audience.patientIds : []));
  if (!all && !ids.size) return;
  const active = await manager.findBy(PatientEntity, { archivedAt: IsNull(), ...(all ? {} : { id: In([...ids]) }) });
  for (const patient of active) changed(patient.id);
}

@Injectable()
export class EventsService {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  list(): Promise<ScheduledEvent[]> {
    return onConnection(this.database, () => readEvents(this.database.manager));
  }

  get(id: string): Promise<ScheduledEvent> {
    return onConnection(this.database, () => findEvent(this.database.manager, id));
  }

  create(input: CreateScheduledEvent): Promise<ScheduledEvent> {
    return idempotentWrite(this.database, 'events:create', input, async (manager, changed) => {
      const { definition } = input;
      await validateAudience(manager, definition.audience, undefined, 'definition.audience.patientIds');
      const id = randomUUID();
      const { name, startTime, durationMinutes } = definition;
      await manager.insert(MeetingEntity, { id, name, startTime, durationMinutes, archivedAt: null });
      await manager.insert(ScheduledEventEntity, { id, version: 1 });
      await manager.insert(ScheduledEventRevisionEntity, {
        eventId: id, version: 1, effectiveDate: startDate(definition), definition,
      });
      await signalAudiences(manager, [definition.audience], changed);
      return findEvent(manager, id);
    });
  }

  edit(id: string, input: EditScheduledEvent): Promise<ScheduledEvent> {
    return idempotentWrite(this.database, 'events:edit:' + id, input, async (manager, changed) => {
      const before = await findEvent(manager, id);
      checkVersion(before.version, input.expectedVersion);
      const version = before.version + 1;
      const { date } = input;
      const definition = eventRevisionOn(before.revisions, date)?.definition;
      if (input.scope === 'future') {
        if (input.definition && input.definition.schedule.kind !== 'monthly' && startDate(input.definition) < date) {
          const field = input.definition.schedule.kind === 'once' ? 'date' : 'startDate';
          badFields([{ field: 'definition.schedule.' + field, message: 'Choose a date on or after the change date.' }]);
        }
        await validateAudience(manager, input.definition?.audience, definition?.audience, 'definition.audience.patientIds');
        await manager.insert(ScheduledEventRevisionEntity, { eventId: id, version, effectiveDate: date, definition: input.definition });
      } else {
        const exception = before.exceptions.find((row) => row.date === date);
        const occurrence = occurrenceOn(before, date);
        if (!definition || definition.schedule.kind === 'once' || (!occurrence && !exception)) {
          badFields([{ field: 'date', message: 'Choose a date with a recurring event occurrence.' }]);
        }
        await validateAudience(manager, input.occurrence?.audience,
          occurrence?.audience ?? definition.audience, 'occurrence.audience.patientIds');
        await manager.save(ScheduledEventExceptionEntity, { eventId: id, date, version, occurrence: input.occurrence });
      }
      await manager.update(ScheduledEventEntity, id, { version });
      const after = await findEvent(manager, id);
      const audiences = input.scope === 'future' ? [...audiencesFrom(before, date), ...audiencesFrom(after, date)]
        : [occurrenceOn(before, date)?.audience, occurrenceOn(after, date)?.audience];
      await signalAudiences(manager, audiences, changed);
      return after;
    });
  }
}
