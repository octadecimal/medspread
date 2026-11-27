import type { MyDay as PatientDay, MyDayItem } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import { useEffect, useState } from 'react';
import { apiRequest } from './api';
import { errorMessage } from './catalog/resource';
import { plannedTime } from './days/clinic-time';
import { useDayRefresh } from './days/day-refresh';
import { clinicDate } from './days/day-store';
import { statusLabels } from './days/dose-checklist';

function DayItem({ item, day, featured = false }: { item: MyDayItem; day: Pick<PatientDay, 'date' | 'timezone'>; featured?: boolean }) {
  const time = (instant: string) => plannedTime(instant, day.date, day.timezone);
  const medication = item.kind === 'medication' ? item : null;
  const status = medication?.status ?? 'pending';
  const occurredAt = medication?.occurredAt;
  const displayTime = occurredAt ?? item.scheduledAt;
  const details = medication && [medication.strengthForm, medication.doseInstructions].filter(Boolean).join(' · ');
  const timeLabel = displayTime ? <time dateTime={displayTime}>{time(displayTime)}</time> : 'Unscheduled';
  if (featured) return <div className="grid gap-1 [overflow-wrap:anywhere]">
    <h3 className="text-[19px] leading-snug font-semibold">{item.name}</h3>
    <div className="flex flex-wrap items-baseline gap-x-2">
      <p className="muted">{timeLabel}{item.kind === 'meeting' && ` · ${item.durationMinutes} min`}</p>
      {status === 'delayed' && <span className="status-tag" data-status={status}>{statusLabels[status]}</span>}
    </div>
    {details && <p className="muted">{details}</p>}
  </div>;

  const description = item.kind === 'meeting' ? `Meeting · ${item.durationMinutes} min` : ['Medication', details].filter(Boolean).join(' · ');
  return <div className="grid gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto] sm:items-start">
    <p className="muted">
      {occurredAt && 'Given at '}
      {timeLabel}
    </p>
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <h3>{item.name}</h3>
      <p className="muted">{description}</p>
      {occurredAt && item.scheduledAt && occurredAt !== item.scheduledAt && <p className="muted">
        Scheduled for <time dateTime={item.scheduledAt}>{time(item.scheduledAt)}</time>
      </p>}
    </div>
    <span className="status-tag justify-self-start" data-status={status}>{status === 'pending' ? 'Scheduled' : statusLabels[status]}</span>
  </div>;
}

export function MyDay() {
  const [request, setRequest] = useState(() => new Date());
  const [snapshot, setSnapshot] = useState<{ request: Date; day?: PatientDay; failure?: string }>();
  const pending = snapshot?.request !== request;
  const savedDay = snapshot?.day;
  const timezone = savedDay?.timezone;
  const day = snapshot && timezone && clinicDate(timezone, snapshot.request) === clinicDate(timezone, request)
    ? savedDay : undefined;
  const failure = pending ? '' : snapshot?.failure;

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
        setSnapshot({ request, day: loaded });
      }
    }, (error: unknown) => {
      if (!signal.aborted) setSnapshot({ request, failure: errorMessage(error) });
    });
    return () => controller.abort();
  }, [request]);
  useDayRefresh(timezone, request, pending, setRequest);

  const now = Date.now();
  const next: Partial<Record<MyDayItem['kind'], MyDayItem>> = {};
  if (day?.scheduleStatus === 'approved') {
    for (const item of day.items) {
      if (!item.scheduledAt || Date.parse(item.scheduledAt) < now) continue;
      if (item.kind === 'medication' && item.status !== 'pending' && item.status !== 'delayed') continue;
      next[item.kind] ??= item;
      if (next.medication && next.meeting) break;
    }
  }

  return <>
    <div className="page-heading">
      <div>
        <h1>My Day</h1>
        {day && <p className="muted"><time dateTime={day.date}>
          {Temporal.PlainDate.from(day.date).toLocaleString('en-US', { dateStyle: 'full' })}
        </time></p>}
      </div>
      <button type="button" disabled={pending} onClick={() => setRequest(new Date())}>Refresh</button>
    </div>
    {pending && !day && <p role="status">Loading your day…</p>}
    {failure && <p className="error" role="alert">Your day could not be loaded. {failure} Use Refresh to retry.</p>}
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
