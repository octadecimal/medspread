import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { readEffectiveGiven } from '../administrations/administration.reads';

@Injectable()
export class ScheduleActuals {
  read(manager: EntityManager, patientId: string, dayId: string) {
    return readEffectiveGiven(manager, patientId, dayId);
  }
}
