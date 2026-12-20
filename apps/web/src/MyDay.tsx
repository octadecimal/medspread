import type { MyDay as PatientDay, MyDayItem, MyDayReminderTarget } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { apiRequest } from './api';
import { errorMessage } from './catalog/resource';
import { plannedTime } from './days/clinic-time';
import { dayReadDeadlineMs, useDayRefresh } from './days/day-refresh';
import { clinicDate } from './days/day-store';
import { GivenAt, statusLabels } from './days/dose-checklist';
import { useEventRefresh } from './event-refresh';
import type { DayNotificationTap } from './native-notifications';

function itemContent(item: MyDayItem, day: PatientDay) {
  const time = (instant: string) => plannedTime(instant, day.date, day.timezone);
  const medication = item.kind === 'medication' ? item : null;
  const status = medication?.status ?? 'pending';
  const occurredAt = status === 'given' ? medication?.occurredAt : null;
  const details = medication ? [medication.strengthForm, medication.doseInstructions].filter(Boolean).join(' · ') : '';
  return {
    name: item.name, status, details,
    scheduledTime: item.scheduledAt ? time(item.scheduledAt) : 'Unscheduled',
    givenTime: occurredAt ? plannedTime(occurredAt, medication?.ownerDate ?? day.date, day.timezone) : null,
    description: item.kind === 'meeting' ? `Event · ${item.durationMinutes} min` : ['Medication', details].filter(Boolean).join(' · '),
  };
}

type DisplayItem = MyDayItem & { content: ReturnType<typeof itemContent>; windowEnd: number };
type DisplayDay = Omit<PatientDay, 'items'> & { items: DisplayItem[] };

const DayItem = memo(function DayItem({ item, day, featured = false, closed = false }: {
  item: DisplayItem; day: DisplayDay; featured?: boolean; closed?: boolean;
}) {
  const { name, status, details, scheduledTime, givenTime, description } = item.content;
  const timeLabel = item.scheduledAt ? <time dateTime={item.scheduledAt}>{scheduledTime}</time> : scheduledTime;
  // For a skipped local end, display the clock change following the last valid millisecond.
  const closedAt = closed && new Date(Math.ceil(item.windowEnd / 1000) * 1000).toISOString();
  if (featured) return <div className="grid gap-1 [overflow-wrap:anywhere]">
    <h3 className="text-[1.1875rem] leading-snug font-semibold">{name}</h3>
    <div className="flex flex-wrap items-baseline gap-x-2">
      <p className="muted">{timeLabel}{item.kind === 'meeting' && ` · ${item.durationMinutes} min`}</p>
      {status === 'delayed' && <span className="status-tag" data-status={status}>{statusLabels[status]}</span>}
    </div>
    {details && <p className="muted">{details}</p>}
  </div>;

  return <div className="grid gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto] sm:items-start">
    <p className="muted">{timeLabel}</p>
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <h3>{name}</h3>
      <p className="muted">{description}</p>
      {closedAt && <p className="muted">Window closed at {plannedTime(closedAt, day.date, day.timezone)}</p>}
    </div>
    <span className="status-tag justify-self-start" data-status={status}>
      {givenTime && item.kind === 'medication' && item.occurredAt ? <GivenAt instant={item.occurredAt} label={givenTime} />
        : status === 'pending' ? 'Scheduled' : statusLabels[status]}
    </span>
  </div>;
});

function displayDay(day: PatientDay): DisplayDay {
  return { ...day, items: day.items.map((item) => ({
    ...item, content: itemContent(item, day),
    windowEnd: item.kind === 'medication' && item.windowEndAt ? Date.parse(item.windowEndAt) : Infinity,
  })) };
}

function nextItems(day: DisplayDay | undefined, now: number) {
  const next: Partial<Record<MyDayItem['kind'], DisplayItem>> = {};
  if (day?.scheduleStatus === 'approved') {
    for (const item of day.items) {
      if (!item.scheduledAt || (item.kind === 'meeting' && Date.parse(item.scheduledAt) < now)) continue;
      if (item.kind === 'medication' && (item.windowEnd < now || (item.status !== 'pending' && item.status !== 'delayed'))) continue;
      next[item.kind] ??= item;
      if (next.medication && next.meeting) break;
    }
  }
  return next;
}

function visibleSchedule(day: DisplayDay, now: number) {
  const { medication, meeting } = nextItems(day, now);
  return JSON.stringify([
    day.scheduleStatus,
    day.items.map(({ content, windowEnd }) => [content, windowEnd]),
    medication?.content,
    meeting?.content,
  ]);
}

type Snapshot = {
  request: Date; day: DisplayDay; serializedDay: string; updatedAt: string | undefined;
  dayTap: DayNotificationTap | undefined; selectedTarget: MyDayReminderTarget | undefined;
};
type View = {
  request: Date; pending: boolean; dayTap: DayNotificationTap | undefined;
  snapshot?: Snapshot; failure?: string | undefined;
};

function dayForRequest(snapshot: Snapshot | undefined, request: Date) {
  if (!snapshot) return undefined;
  const { day } = snapshot;
  return snapshot.request === request || clinicDate(day.timezone, snapshot.request) === clinicDate(day.timezone, request)
    ? day : undefined;
}

function locateReminder(day: DisplayDay, target: MyDayReminderTarget | undefined) {
  if (!target || target.dayId !== day.dayId || target.date !== day.date) return undefined;
  if (day.items.some(({ id }) => id === target.itemId)) return target;
  // Only a single occurrence has the assignment ID as its item ID.
  const meeting = day.items.find(({ kind, id }) => kind === 'meeting' && id === target.meetingAssignmentId);
  return meeting ? { ...target, itemId: meeting.id } : undefined;
}

export function MyDay({ dayTap, onDayTapHandled }: { dayTap?: DayNotificationTap | undefined; onDayTapHandled?: () => void }) {
  const [{ request, pending, snapshot, failure, dayTap: activeTap }, setView] = useState<View>(
    () => ({ request: new Date(), pending: true, dayTap }),
  );
  const setRequest = useCallback<Dispatch<SetStateAction<Date>>>((update) => setView((current) => {
    const request = typeof update === 'function' ? update(current.request) : update;
    return request === current.request ? current : { ...current, request, pending: true };
  }), []);
  const day = failure ? undefined : dayForRequest(snapshot, request);

  const refresh = useCallback(() => setRequest(new Date()), [setRequest]);
  const ready = useEventRefresh('/me/day/events', refresh);
  const previousTap = useRef(dayTap);
  useLayoutEffect(() => {
    if (!dayTap) return;
    if (previousTap.current !== dayTap) {
      previousTap.current = dayTap;
      setView((current) => ({ ...current, request: new Date(), pending: true, dayTap }));
    }
    onDayTapHandled?.();
  }, [dayTap, onDayTapHandled]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<PatientDay>('/me/day', { signal }, dayReadDeadlineMs).then((loaded) => {
      if (signal.aborted) return;
      const completedAt = new Date();
      const completedDate = clinicDate(loaded.timezone, completedAt);
      if (completedDate !== loaded.date && completedDate !== clinicDate(loaded.timezone, request)) {
        setRequest((current) => current === request ? completedAt : current);
      } else {
        const now = completedAt.getTime();
        const serializedDay = JSON.stringify(loaded);
        setView((current) => {
          if (current.request !== request) return current;
          const previous = dayForRequest(current.snapshot, request);
          const day = current.snapshot?.serializedDay === serializedDay ? current.snapshot.day : displayDay(loaded);
          let updatedAt = previous?.date === day.date ? current.snapshot?.updatedAt : undefined;
          if (previous && previous !== day && previous.date === day.date && visibleSchedule(previous, now) !== visibleSchedule(day, now)) {
            updatedAt = completedAt.toISOString();
          }
          const target = current.dayTap === current.snapshot?.dayTap ? current.snapshot?.selectedTarget : current.dayTap?.target;
          const selectedTarget = locateReminder(day, target);
          return { ...current, pending: false, failure: undefined,
            snapshot: { request, day, serializedDay, updatedAt, dayTap: current.dayTap, selectedTarget } };
        });
      }
    }, (error: unknown) => {
      if (!signal.aborted) setView((current) => current.request === request
        ? { ...current, pending: false, failure: errorMessage(error) } : current);
    });
    return () => controller.abort();
  }, [ready, request, setRequest]);
  useDayRefresh(snapshot?.day.timezone, request, pending, setRequest);

  const [, refreshClock] = useState(0);
  const now = Date.now();
  let upcomingWindowEnd = Infinity;
  let closedWindow = false;
  for (const { windowEnd } of day?.items ?? []) {
    if (windowEnd < now) closedWindow = true;
    else if (windowEnd >= now) upcomingWindowEnd = Math.min(upcomingWindowEnd, windowEnd);
  }
  useEffect(() => {
    if (!Number.isFinite(upcomingWindowEnd)) return;
    const timer = window.setTimeout(() => refreshClock((clock) => clock + 1), upcomingWindowEnd - Date.now() + 1);
    return () => window.clearTimeout(timer);
  }, [upcomingWindowEnd]);

  const next = nextItems(day, now);
  const updatedAt = snapshot?.updatedAt;
  const { date, timezone } = day ?? {};
  const updatedTime = useMemo(() => updatedAt && date && timezone ? plannedTime(updatedAt, date, timezone) : null,
    [updatedAt, date, timezone]);
  const selectedTarget = day && snapshot?.dayTap === activeTap ? snapshot?.selectedTarget : undefined;
  const selectedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const row = selectedRow.current;
    if (!selectedTarget || !row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'center' });
  }, [selectedTarget]);

  return <>
    <div className="page-heading">
      <div>
        <h1>My Day</h1>
        {day && <p className="muted"><time dateTime={day.date}>
          {Temporal.PlainDate.from(day.date).toLocaleString('en-US', { dateStyle: 'full' })}
        </time></p>}
        <p className="muted text-xs" role="status">{updatedTime && <>
          Schedule updated at <time dateTime={updatedAt}>{updatedTime}</time>
        </>}</p>
      </div>
      <button type="button" disabled={pending} onClick={refresh}>Refresh</button>
    </div>
    {pending && !day && <p role="status">Loading your day…</p>}
    {!pending && failure && <p className="error" role="alert">Your day could not be loaded. {failure} Use Refresh to retry.</p>}
    {day && <>
      {day.scheduleStatus === 'unavailable' ? <p className="card muted">Your schedule is not available yet.</p>
        : <div className="mb-3 grid gap-3 sm:grid-cols-2">
          {([['medication', 'Next Medication'], ['meeting', 'Next Event']] as const).map(([kind, title]) => {
            const item = next[kind];
            const id = `my-day-next-${kind}`;
            return <section key={kind} aria-labelledby={id} className="card mb-0 border-blue-200 bg-blue-50">
              <h2 id={id} className="mb-1 text-xs font-medium text-slate-600">{title}</h2>
              {item ? <DayItem item={item} day={day} featured />
                : <p className="muted">{kind === 'medication' && closedWindow ? 'Medication window closed.' : `No upcoming ${kind === 'meeting' ? 'event' : kind} today.`}</p>}
            </section>;
          })}
        </div>}
      <section aria-labelledby="my-day-schedule" className="card">
        <h2 id="my-day-schedule">Today’s schedule</h2>
        {day.items.length ? <ol className="daily-list -mx-3 -mb-3">
          {day.items.map((item) => {
            const target = selectedTarget?.itemId === item.id ? selectedTarget : undefined;
            const moved = target && item.scheduledAt && Date.parse(item.scheduledAt) !== Date.parse(target.scheduledAt);
            return <li key={item.id} aria-label={item.name} aria-describedby={moved ? 'my-day-reminder-time' : undefined}
              ref={target ? selectedRow : undefined} tabIndex={target ? -1 : undefined}
              className={`px-3 last:pb-3${item.kind === 'meeting' ? ' bg-indigo-50 last:rounded-b-lg' : ''}${target ? ' outline-2 -outline-offset-2 outline-blue-700' : ''}`}>
              <DayItem item={item} day={day} closed={item.windowEnd < now} />
              {moved && <p className="muted mt-1" id="my-day-reminder-time">Notification time was{' '}
                <time dateTime={target.scheduledAt}>{plannedTime(target.scheduledAt, day.date, day.timezone)}</time>.
              </p>}
            </li>;
          })}
        </ol> : <p className="muted">No items to display.</p>}
      </section>
    </>}
  </>;
}
