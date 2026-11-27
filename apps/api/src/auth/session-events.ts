import { UnauthorizedException, type MessageEvent } from '@nestjs/common';
import { defer, fromEvent, map, merge, of, takeUntil, timer, type Observable } from 'rxjs';
import type { AuthRequest } from './auth.service';

export function sessionEvents(request: AuthRequest, changes: Observable<MessageEvent>) {
  return defer(() => {
    const session = request.identity?.session;
    const remaining = (session?.expiresAt ?? 0) - performance.now();
    if (!session || session.lifetime.signal.aborted || remaining <= 0) throw new UnauthorizedException();

    return merge(
      of({ comment: 'connected' }),
      timer(25_000, 25_000).pipe(map(() => ({ comment: 'keepalive' }))),
      changes,
    ).pipe(takeUntil(merge(fromEvent(session.lifetime.signal, 'abort'), timer(remaining))));
  });
}
