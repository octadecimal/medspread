import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Meeting, MeetingInput } from '@medspread/contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { checkUnchanged } from '../validation';
import { MeetingEntity } from './catalog.entities';

async function findMeeting(manager: EntityManager, id: string) {
  const meeting = await manager.findOneBy(MeetingEntity, { id });
  if (!meeting) throw new NotFoundException('Meeting not found.');
  return meeting;
}

@Injectable()
export class MeetingsService {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  list(): Promise<Meeting[]> {
    return onConnection(this.database, () => this.database.manager.find(MeetingEntity, { order: { name: 'ASC', id: 'ASC' } }));
  }

  get(id: string): Promise<Meeting> {
    return onConnection(this.database, () => findMeeting(this.database.manager, id));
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
      if (expected) {
        const { name, startTime, durationMinutes } = await findMeeting(manager, id);
        checkUnchanged({ name, startTime, durationMinutes }, expected);
      }
      const { affected } = await manager.update(MeetingEntity, { id, archivedAt: IsNull() }, input);
      if (!affected) {
        await findMeeting(manager, id);
        throw new ConflictException('Archived meetings cannot be edited.');
      }
      return { id, ...input, archivedAt: null };
    });
  }

  archive(id: string): Promise<void> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const { affected } = await manager.update(MeetingEntity, { id, archivedAt: IsNull() }, { archivedAt: new Date().toISOString() });
      if (!affected) await findMeeting(manager, id);
    });
  }
}
