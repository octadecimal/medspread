import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Meeting, MeetingInput } from '@medspread/contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { catalogMeetings } from '../events/event-occurrences';
import { checkUnchanged } from '../validation';
import { MeetingEntity, meetingRules } from './catalog.entities';

async function findMeeting(manager: EntityManager, id: string) {
  const meeting = await catalogMeetings(manager).andWhere('meeting.id = :id', { id }).getOne();
  if (!meeting) throw new NotFoundException('Event not found.');
  return meeting;
}

function catalogMeeting(row: MeetingEntity): Meeting {
  return { id: row.id, ...meetingRules(row), archivedAt: row.archivedAt };
}

@Injectable()
export class MeetingsService {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  list(): Promise<Meeting[]> {
    return onConnection(this.database, async () => {
      const rows = await catalogMeetings(this.database.manager).orderBy('meeting.name').addOrderBy('meeting.id').getMany();
      return rows.map(catalogMeeting);
    });
  }

  get(id: string): Promise<Meeting> {
    return onConnection(this.database, async () => catalogMeeting(await findMeeting(this.database.manager, id)));
  }

  create(input: MeetingInput): Promise<Meeting> {
    return onConnection(this.database, async () => {
      const meeting = { id: randomUUID(), ...input, archivedAt: null };
      await this.database.manager.insert(MeetingEntity, meeting);
      return meeting;
    });
  }

  update(id: string, input: MeetingInput, expected?: MeetingInput): Promise<Meeting> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const current = await findMeeting(manager, id);
      if (expected) checkUnchanged(meetingRules(current), expected);
      const { affected } = await manager.update(MeetingEntity, { id, archivedAt: IsNull() }, {
        ...input, weekdays: input.weekdays ?? null,
      });
      if (!affected) throw new ConflictException('Archived events cannot be edited.');
      return { id, ...input, archivedAt: null };
    });
  }

  archive(id: string): Promise<void> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      await findMeeting(manager, id);
      await manager.update(MeetingEntity, { id, archivedAt: IsNull() }, { archivedAt: new Date().toISOString() });
    });
  }
}
