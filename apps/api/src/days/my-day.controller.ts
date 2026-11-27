import { Controller, Get, Header, Inject, Req, Sse, type MessageEvent } from '@nestjs/common';
import { filter, map } from 'rxjs';
import { DataSource } from 'typeorm';
import { PatientId, PatientOnly } from '../auth/auth.guard';
import type { AuthRequest } from '../auth/auth.service';
import { sessionEvents } from '../auth/session-events';
import { myDayChanges } from './my-day-changes';
import { MyDayService } from './my-day.service';

@Controller('me/day')
export class MyDayController {
  constructor(
    @Inject(MyDayService) private readonly myDay: MyDayService,
    @Inject(DataSource) private readonly database: DataSource,
  ) {}

  @Get()
  @PatientOnly()
  @Header('Cache-Control', 'no-store')
  day(@PatientId() patientId: string) {
    return this.myDay.today(patientId);
  }

  @Sse('events')
  @PatientOnly()
  events(@PatientId() patientId: string, @Req() request: AuthRequest) {
    const changes = myDayChanges(this.database).pipe(
      filter(({ patientId: affected, revoked }) => !revoked && (affected === undefined || affected === patientId)),
      map((): MessageEvent => ({ type: 'changed', data: '' })),
    );
    return sessionEvents(request, changes);
  }
}
