import type { MyDay as PatientDay, MyDayItem, MyDayReminderTarget } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { apiRequest } from './api';
import { errorMessage } from './catalog/resource';
import { plannedTime } from './days/clinic-time';
import { DayRail, doseNode, type RailEntry } from './days/day-rail';
import { dayReadDeadlineMs, useDayRefresh } from './days/day-refresh';
import { DaySpread } from './days/day-spread';
import { clinicDate } from './days/day-store';
import { useDisplayClock } from './days/display-clock';
import { GivenAt, statusLabels } from './days/dose-checklist';
import { useEventRefresh } from './event-refresh';
import type { DayNotificationTap } from './native-notifications';
import './MyDay.css';

function itemContent(item: MyDayItem, day: PatientDay) {
  const medication = item.kind === 'medication' ? item : null;
  const occurredAt = medication?.status === 'given' ? medication.occurredAt : null;
  return {
    name: item.name,
    status: medication?.status,
    details: item.kind === 'meeting' ? `Event · ${item.durationMinutes} min`
      : [item.strengthForm, item.doseInstructions].filter(Boolean).join(' · '),
    // A delayed dose has no time while its planned time waits for review, which is not the same as unscheduled.
    scheduledTime: item.scheduledAt ? plannedTime(item.scheduledAt, day.date, day.timezone)
      : medication?.status === 'delayed' ? '' : 'Unscheduled',
    givenTime: occurredAt ? plannedTime(occurredAt, medication?.ownerDate ?? day.date, day.timezone) : null,
  };
}

type DisplayItem = MyDayItem & { content: ReturnType<typeof itemContent>; when: number; windowEnd: number };
type DisplayEvent = Extract<DisplayItem, { kind: 'meeting' }>;
type DisplayDay = Omit<PatientDay, 'items'> & { items: DisplayItem[] };

function displayDay(day: PatientDay): DisplayDay {
  return { ...day, items: day.items.map((item) => ({
    ...item, content: itemContent(item, day),
    when: item.scheduledAt ? Date.parse(item.scheduledAt) : Infinity,
    windowEnd: item.kind === 'medication' && item.windowEndAt ? Date.parse(item.windowEndAt) : Infinity,
  })) };
}

function outstanding(item: DisplayItem) {
  return item.kind === 'medication' && (item.status === 'pending' || item.status === 'delayed');
}

// Elapsed minutes from the start instant, so a clock change doesn't stretch or shorten an event.
function eventEnd(item: DisplayEvent) {
  return item.when + item.durationMinutes * 60_000;
}

// Match the patient feed's order without treating an actual time as a planned slot.
function railTime(item: DisplayItem) {
  return item.kind === 'medication' && !item.scheduledAt && item.occurredAt ? Date.parse(item.occurredAt) : item.when;
}

function nextItems(day: DisplayDay, now: number) {
  let medication: DisplayItem | undefined;
  let additional = 0;
  const current: DisplayEvent[] = [];
  let upcoming: DisplayEvent[] = [];
  const approved = day.scheduleStatus === 'approved';
  if (approved || day.unavailableReason) {
    for (const item of day.items) {
      if (!item.scheduledAt) continue;
      if (item.kind === 'meeting') {
        // An event is happening from its start until, but not including, its end.
        if (item.when <= now) {
          if (now < eventEnd(item)) current.push(item);
        } else if (item.when < (upcoming[0]?.when ?? Infinity)) upcoming = [item];
        else if (item.when === upcoming[0]?.when) upcoming.push(item);
      } else if (approved && item.when >= now && item.windowEnd >= now && outstanding(item)) {
        if (item.when < (medication?.when ?? Infinity)) {
          medication = item;
          additional = 0;
        } else if (item.when === medication?.when) additional++;
      }
    }
  }
  return { medication, additional, current: current.sort((a, b) => a.when - b.when), upcoming };
}

function timeUntil(when: number, now: number) {
  const minutes = Math.ceil((when - now) / 60000);
  if (!minutes) return 'Due now';
  const hours = Math.floor(minutes / 60);
  return ['in', hours && hours + ' h', minutes % 60 && minutes % 60 + ' min'].filter(Boolean).join(' ');
}

function EventTime({ event }: { event: DisplayEvent }) {
  return <p>
    <span><time dateTime={event.scheduledAt}>{event.content.scheduledTime}</time> ·</span>{' '}
    <span>{event.durationMinutes} min</span>
  </p>;
}

function EventCard({ id, title, events, empty }: { id: string; title: string; events: DisplayEvent[]; empty?: string }) {
  const only = events.length === 1 ? events[0] : undefined;
  return <section className="my-day-event card" aria-labelledby={id}>
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
      <path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 4v3M9 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z" />
    </svg>
    <div>
      <h2 id={id}>{title}</h2>
      {only ? <h3>{only.name}</h3> : events.length ? <ul>
        {events.map(event => <li key={event.id}>
          <h3>{event.name}</h3>
          <EventTime event={event} />
        </li>)}
      </ul> : <p>{empty}</p>}
    </div>
    {only && <EventTime event={only} />}
  </section>;
}

function NextItems({ day, now }: { day: DisplayDay; now: number }) {
  const { medication, additional, current, upcoming } = nextItems(day, now);
  const clock = medication?.content.scheduledTime.match(/^(\d+:\d+) (.+)$/);
  const remaining = day.items.filter(item => item.scheduledAt && outstanding(item));
  const closed = remaining.length > 0 && remaining.every(item => item.windowEnd < now);
  return <>
    {day.unavailableReason ? <p className="card muted">Staff are updating your medication times.</p>
    : <section className="my-day-hero" aria-labelledby="my-day-next-medication">
      <h2 className="my-day-eyebrow" id="my-day-next-medication">Next Medication</h2>
      {medication?.scheduledAt ? <>
        <time dateTime={medication.scheduledAt}>
          {clock ? <>{clock[1]}<small> {clock[2]}</small></> : medication.content.scheduledTime}
        </time>
        <h3>{medication.name}</h3>
        {medication.content.details && <p>{medication.content.details}</p>}
        {additional > 0 && <p>+{additional} more at this time</p>}
        <span className="my-day-countdown">{timeUntil(medication.when, now)}</span>
        {medication.content.status === 'delayed' && <span className="status-tag" data-status="delayed">Delayed</span>}
      </> : <p>{closed ? 'Medication window closed.' : 'No upcoming medication today.'}</p>}
    </section>}
    {current.length > 0 && <EventCard id="my-day-current-event" title="Happening now" events={current} />}
    <EventCard id="my-day-next-meeting" title="Next Event" events={upcoming} empty="No upcoming event today." />
  </>;
}

function ItemDetails({ item, day, now }: { item: DisplayItem; day: DisplayDay; now: number }) {
  const { details, givenTime } = item.content;
  // For a skipped local end, display the clock change following the last valid millisecond.
  const closedAt = item.windowEnd < now && new Date(Math.ceil(item.windowEnd / 1000) * 1000).toISOString();
  return <>
    <h3 data-unscheduled={item.scheduledAt ? undefined : ''}>{item.name}</h3>
    {details && <p className="muted">{details}</p>}
    {item.kind === 'medication' && item.status !== 'pending' && <span className="status-tag" data-status={item.status}>
      {givenTime && item.occurredAt ? <GivenAt instant={item.occurredAt} label={givenTime} /> : statusLabels[item.status]}
    </span>}
    {outstanding(item) && <>
      {item.content.scheduledTime && <span hidden id={'planned-' + item.id}>Planned time · {item.content.scheduledTime}</span>}
      <p id={'unrecorded-' + item.id} className={item.when < now ? 'rail-late' : 'sr-only'}>
        {item.when < now ? 'Not recorded yet — check in with staff' : 'Not recorded yet'}
      </p>
    </>}
    {closedAt && <p className="muted">Window closed at {plannedTime(closedAt, day.date, day.timezone)}</p>}
  </>;
}

const Schedule = memo(function Schedule({ day, now, selectedTarget }: {
  day: DisplayDay; now: number; selectedTarget: MyDayReminderTarget | undefined;
}) {
  const selectedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const row = selectedRow.current;
    if (!selectedTarget || !row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'center' });
  }, [selectedTarget]);

  const { date, timezone } = day;
  const today = clinicDate(timezone, new Date(now)) === date;
  const entries: RailEntry[] = day.items.map(item => {
    const target = selectedTarget?.itemId === item.id ? selectedTarget : undefined;
    const moved = target && item.scheduledAt && item.when !== Date.parse(target.scheduledAt);
    const description = [
      outstanding(item) && item.content.scheduledTime && `planned-${item.id}`,
      outstanding(item) && `unrecorded-${item.id}`,
      moved && 'my-day-reminder-time',
    ].filter(Boolean).join(' ');
    return {
      key: item.id, when: railTime(item), time: item.content.scheduledTime,
      node: item.kind === 'meeting' ? 'event' : doseNode(item.status, item.when, now),
      rowProps: {
        'aria-label': item.name, 'aria-describedby': description || undefined,
        ref: target ? selectedRow : undefined, tabIndex: target ? -1 : undefined,
      },
      body: <>
        <ItemDetails item={item} day={day} now={now} />
        {moved && <p className="muted" id="my-day-reminder-time">Notification time was{' '}
          <time dateTime={target.scheduledAt}>{plannedTime(target.scheduledAt, date, timezone)}</time>.
        </p>}
      </>,
    };
  });
  const doses = day.items.flatMap(item => item.kind === 'medication' && item.status !== 'cancelled'
    ? [{ key: item.id, when: item.when, node: doseNode(item.status, item.when, now) }] : []);
  // A withheld time isn't a missing one, so the overview leaves that delayed dose out instead of counting it.
  const overview = day.scheduleStatus === 'approved' ? doses
    : doses.filter(dose => dose.node !== 'delayed' || Number.isFinite(dose.when));
  const reviewing = Boolean(day.unavailableReason);
  // With nothing to list during a review, an empty schedule would read as a day with no medication.
  if (reviewing && !entries.length) return null;
  const events = day.items.flatMap(item => item.kind === 'meeting'
    ? [{ key: item.id, when: item.when, duration: item.durationMinutes }] : []);
  return <section aria-labelledby="my-day-schedule">
    <div className="my-day-summary">
      <h2 id="my-day-schedule">Today’s schedule</h2>
      {day.scheduleStatus === 'approved' && doses.length > 0 &&
        <p className="muted">{doses.filter(dose => dose.node === 'given').length} of {doses.length} given</p>}
    </div>
    <div className="card">
      {entries.length ? <>
        {/* My Day has no clinic window. Use the clinic day as the axis, never a dose's individual deadline. */}
        {/* During a review the spread would count a day's doses as none, so it needs a dose to count. */}
        {(!reviewing || overview.length > 0) &&
          <DaySpread date={date} timezone={timezone} window={{ start: '00:00', end: '23:59' }}
            doses={overview} events={events} now={today ? now : undefined} />}
        <DayRail entries={entries} now={now} nowLabel={today ? plannedTime(new Date(now).toISOString(), date, timezone) : undefined} />
      </> : <p className="muted">No items to display.</p>}
    </div>
  </section>;
});

function visibleSchedule(day: DisplayDay, now: number) {
  const { medication, additional, current, upcoming } = nextItems(day, now);
  return JSON.stringify([
    day.scheduleStatus,
    day.unavailableReason,
    day.items.map(({ content, windowEnd }) => [content, windowEnd]),
    medication?.content,
    additional,
    current.map(({ content }) => content),
    upcoming.map(({ content }) => content),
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

  const slots = day?.items.flatMap(item => [railTime(item), item.windowEnd, item.kind === 'meeting' ? eventEnd(item) : Infinity])
    .filter(Number.isFinite);
  const now = useDisplayClock(day?.timezone ?? 'UTC', day?.date, slots);
  const updatedAt = snapshot?.updatedAt;
  const { date, timezone } = day ?? {};
  const updatedTime = useMemo(() => updatedAt && date && timezone ? plannedTime(updatedAt, date, timezone) : null,
    [updatedAt, date, timezone]);
  const selectedTarget = day && snapshot?.dayTap === activeTap ? snapshot?.selectedTarget : undefined;

  return <div className="my-day">
    <div className="page-heading">
      <div>
        {day && <p className="my-day-eyebrow muted"><time dateTime={day.date}>
          {Temporal.PlainDate.from(day.date).toLocaleString('en-US', { dateStyle: 'full' })}
        </time></p>}
        <h1>My Day</h1>
        <p className="muted text-xs" role="status">{updatedTime && <>
          Schedule updated at <time dateTime={updatedAt}>{updatedTime}</time>
        </>}</p>
      </div>
      <button type="button" disabled={pending} onClick={refresh}>Refresh</button>
    </div>
    {pending && !day && <p className="card muted" role="status">Loading your day…</p>}
    {!pending && failure && <p className="error" role="alert">Your day could not be loaded. {failure} Use Refresh to retry.</p>}
    {day && <>
      {day.scheduleStatus === 'unavailable' && !day.unavailableReason
        ? <p className="card muted">Your schedule is not available yet.</p>
        : <NextItems day={day} now={now} />}
      <Schedule day={day} now={now} selectedTarget={selectedTarget} />
    </>}
  </div>;
}
