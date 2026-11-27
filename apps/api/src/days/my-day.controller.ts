import { Controller, Get, Header, Inject, Req, Sse, UnauthorizedException, type MessageEvent } from '@nestjs/common';
import { filter, fromEvent, map, merge, of, takeUntil, timer } from 'rxjs';
import { DataSource } from 'typeorm';
import { PatientId, PatientOnly } from '../auth/auth.guard';
import type { AuthRequest } from '../auth/auth.service';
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
    const session = request.identity?.session;
    const remaining = (session?.expiresAt ?? 0) - performance.now();
    if (!session || session.lifetime.signal.aborted || remaining <= 0) throw new UnauthorizedException();

    const changes = myDayChanges(this.database).pipe(
      filter(({ patientId: affected, revoked }) => !revoked && (affected === undefined || affected === patientId)),
      map((): MessageEvent => ({ type: 'changed', data: '' })),
    );
    return merge(
      of({ comment: 'connected' }),
      timer(25_000, 25_000).pipe(map(() => ({ comment: 'keepalive' }))),
      changes,
    ).pipe(takeUntil(merge(fromEvent(session.lifetime.signal, 'abort'), timer(remaining))));
  }
}
