import type { MyDay as PatientDay, MyDayItem } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { apiRequest } from './api';
import { errorMessage } from './catalog/resource';
import { plannedTime } from './days/clinic-time';
import { useDayRefresh } from './days/day-refresh';
import { clinicDate } from './days/day-store';
import { statusLabels } from './days/dose-checklist';

function itemContent(item: MyDayItem, day: PatientDay) {
  const time = (instant: string) => plannedTime(instant, day.date, day.timezone);
  const medication = item.kind === 'medication' ? item : null;
  const status = medication?.status ?? 'pending';
  const occurredAt = medication?.occurredAt;
  const displayTime = occurredAt ?? item.scheduledAt;
  const details = medication ? [medication.strengthForm, medication.doseInstructions].filter(Boolean).join(' · ') : '';
  return {
    name: item.name, status, details, given: Boolean(occurredAt),
    time: displayTime ? time(displayTime) : 'Unscheduled',
    scheduledFor: occurredAt && item.scheduledAt && occurredAt !== item.scheduledAt ? time(item.scheduledAt) : '',
    description: item.kind === 'meeting' ? `Meeting · ${item.durationMinutes} min` : ['Medication', details].filter(Boolean).join(' · '),
  };
}

function DayItem({ item, day, featured = false }: { item: MyDayItem; day: PatientDay; featured?: boolean }) {
  const { name, status, details, given, time, scheduledFor, description } = itemContent(item, day);
  const displayTime = (item.kind === 'medication' ? item.occurredAt : null) ?? item.scheduledAt;
  const timeLabel = displayTime ? <time dateTime={displayTime}>{time}</time> : time;
  if (featured) return <div className="grid gap-1 [overflow-wrap:anywhere]">
    <h3 className="text-[19px] leading-snug font-semibold">{name}</h3>
    <div className="flex flex-wrap items-baseline gap-x-2">
      <p className="muted">{timeLabel}{item.kind === 'meeting' && ` · ${item.durationMinutes} min`}</p>
      {status === 'delayed' && <span className="status-tag" data-status={status}>{statusLabels[status]}</span>}
    </div>
    {details && <p className="muted">{details}</p>}
  </div>;

  return <div className="grid gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto] sm:items-start">
    <p className="muted">
      {given && 'Given at '}
      {timeLabel}
    </p>
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <h3>{name}</h3>
      <p className="muted">{description}</p>
      {scheduledFor && <p className="muted">
        Scheduled for <time dateTime={item.scheduledAt ?? undefined}>{scheduledFor}</time>
      </p>}
    </div>
    <span className="status-tag justify-self-start" data-status={status}>{status === 'pending' ? 'Scheduled' : statusLabels[status]}</span>
  </div>;
}

function nextItems(day: PatientDay | undefined, now: number) {
  const next: Partial<Record<MyDayItem['kind'], MyDayItem>> = {};
  if (day?.scheduleStatus === 'approved') {
    for (const item of day.items) {
      if (!item.scheduledAt || Date.parse(item.scheduledAt) < now) continue;
      if (item.kind === 'medication' && item.status !== 'pending' && item.status !== 'delayed') continue;
      next[item.kind] ??= item;
      if (next.medication && next.meeting) break;
    }
  }
  return next;
}

function visibleSchedule(day: PatientDay, now: number) {
  const { medication, meeting } = nextItems(day, now);
  return JSON.stringify([
    day.scheduleStatus,
    day.items.map((item) => itemContent(item, day)),
    medication && itemContent(medication, day),
    meeting && itemContent(meeting, day),
  ]);
}

type Snapshot = { request: Date; day: PatientDay; updatedAt?: string };
type View = { request: Date; pending: boolean; snapshot?: Snapshot; failure?: string };

function dayForRequest(snapshot: Snapshot | undefined, request: Date) {
  if (!snapshot) return undefined;
  const { day } = snapshot;
  return clinicDate(day.timezone, snapshot.request) === clinicDate(day.timezone, request) ? day : undefined;
}

export function MyDay() {
  const [{ request, pending, snapshot, failure }, setView] = useState<View>(() => ({ request: new Date(), pending: true }));
  const setRequest = useCallback<Dispatch<SetStateAction<Date>>>((update) => setView((current) => {
    const request = typeof update === 'function' ? update(current.request) : update;
    return request === current.request ? current : { ...current, request, pending: true };
  }), []);
  const day = failure ? undefined : dayForRequest(snapshot, request);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let stream: EventSource;
    let retry: number | undefined;
    const refresh = () => setRequest(new Date());
    const connect = () => {
      stream = new EventSource('/api/me/day/events');
      stream.addEventListener('open', refresh);
      stream.addEventListener('changed', refresh);
      stream.addEventListener('error', () => {
        if (stream.readyState !== EventSource.CLOSED) return;
        // EventSource hides HTTP errors. The JSON read also checks whether the session ended.
        refresh();
        retry = window.setTimeout(connect, 5000);
      });
    };
    connect();
    return () => {
      window.clearTimeout(retry);
      stream.close();
    };
  }, [setRequest]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<PatientDay>('/me/day', { signal }).then((loaded) => {
      if (signal.aborted) return;
      const completedAt = new Date();
      const completedDate = clinicDate(loaded.timezone, completedAt);
      if (completedDate !== loaded.date && completedDate !== clinicDate(loaded.timezone, request)) {
        setRequest((current) => current === request ? completedAt : current);
      } else {
        const now = completedAt.getTime();
        setView((current) => {
          if (current.request !== request) return current;
          const previous = dayForRequest(current.snapshot, request);
          let updatedAt = previous?.date === loaded.date ? current.snapshot?.updatedAt : undefined;
          if (previous?.date === loaded.date && visibleSchedule(previous, now) !== visibleSchedule(loaded, now)) {
            updatedAt = completedAt.toISOString();
          }
          return { request, pending: false, snapshot: { request, day: loaded, updatedAt } };
        });
      }
    }, (error: unknown) => {
      if (!signal.aborted) setView((current) => current.request === request
        ? { ...current, pending: false, failure: errorMessage(error) } : current);
    });
    return () => controller.abort();
  }, [request, setRequest]);
  useDayRefresh(snapshot?.day.timezone, request, pending, setRequest);

  const next = nextItems(day, Date.now());
  const updatedAt = snapshot?.updatedAt;

  return <>
    <div className="page-heading">
      <div>
        <h1>My Day</h1>
        {day && <p className="muted"><time dateTime={day.date}>
          {Temporal.PlainDate.from(day.date).toLocaleString('en-US', { dateStyle: 'full' })}
        </time></p>}
        <p className="muted text-xs" role="status">{day && updatedAt && <>
          Schedule updated at <time dateTime={updatedAt}>{plannedTime(updatedAt, day.date, day.timezone)}</time>
        </>}</p>
      </div>
      <button type="button" disabled={pending} onClick={() => setRequest(new Date())}>Refresh</button>
    </div>
    {pending && !day && <p role="status">Loading your day…</p>}
    {!pending && failure && <p className="error" role="alert">Your day could not be loaded. {failure} Use Refresh to retry.</p>}
    {day && <>
      {day.scheduleStatus === 'unavailable' ? <p className="card muted">Your schedule is not available yet.</p>
        : <div className="mb-3 grid gap-3 sm:grid-cols-2">
          {([['medication', 'Next Medication'], ['meeting', 'Next Meeting']] as const).map(([kind, title]) => {
            const item = next[kind];
            const id = `my-day-next-${kind}`;
            return <section key={kind} aria-labelledby={id} className="card mb-0 border-blue-200 bg-blue-50">
              <h2 id={id} className="mb-1 text-[12px] font-medium text-slate-600">{title}</h2>
              {item ? <DayItem item={item} day={day} featured /> : <p className="muted">No upcoming {kind} today.</p>}
            </section>;
          })}
        </div>}
      <section aria-labelledby="my-day-schedule" className="card">
        <h2 id="my-day-schedule">Today’s schedule</h2>
        {day.items.length ? <ol className="daily-list -mx-3 -mb-3">
          {day.items.map((item) => <li key={item.id} aria-label={item.name}
            className={`px-3 last:pb-3${item.kind === 'meeting' ? ' bg-indigo-50 last:rounded-b-lg' : ''}`}>
            <DayItem item={item} day={day} />
          </li>)}
        </ol> : <p className="muted">No items to display.</p>}
      </section>
    </>}
  </>;
}
