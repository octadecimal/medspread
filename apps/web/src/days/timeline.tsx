import type { Immutable } from '@hookstate/core';
import type { DayPlan } from '@medspread/contracts';
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import { formatDuration, formatTime } from '../time';
import { clinicOccurrences, plannedTime, readableTimestamp } from './clinic-time';
import { DayRail, doseNode, type RailEntry } from './day-rail';
import { DaySpread } from './day-spread';
import { clinicDate } from './day-store';
import { useDisplayClock } from './display-clock';
import { DoseActions, doseHeadingId, DoseStatusTag, type DoseControls } from './dose-checklist';
import { summarizeDoses } from './dose-summary';

function details({ medication: { rules } }: Immutable<DayPlan['obligations'][number]>) {
  return [rules.strengthForm, rules.doseInstructions].filter(Boolean).join(' · ');
}

function dayProgress(day: Immutable<DayPlan>) {
  const { doses, given } = summarizeDoses(day);
  const actuals = new Map(day.receivedAdministrations.map(event =>
    [event.obligationId, { name: event.medication.rules.name, at: event.occurredAt }]));
  for (const { status, obligation } of doses) {
    if (status !== 'given' || !obligation) continue;
    if (actuals.has(obligation.id)) continue;
    const at = day.givenAtByObligation?.[obligation.id];
    // Without every actual timestamp we can't tell which dose was given last.
    if (!at) return { total: doses.length, given, last: undefined };
    actuals.set(obligation.id, { name: obligation.medication.rules.name, at });
  }
  const last = actuals.size === given
    ? [...actuals.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] : undefined;
  return { total: doses.length, given, last };
}

export const Timeline = memo(function Timeline({ day, highlighted, children, ...controls }: DoseControls & {
  day: Immutable<DayPlan>; highlighted?: ReadonlySet<string> | undefined; children?: ReactNode;
}) {
  const timeline = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!highlighted) return;
    const first = timeline.current?.querySelector<HTMLElement>('[data-timing-conflict]');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView?.({ block: 'center' });
  }, [highlighted]);
  const { date, timezone } = day;
  const slots = day.obligations.map(dose => dose.currentPlannedAt ? Date.parse(dose.currentPlannedAt) : Infinity);
  const now = useDisplayClock(timezone, date, slots.filter(Number.isFinite));
  const today = clinicDate(timezone, new Date(now)) === date;
  const nowLabel = today ? plannedTime(new Date(now).toISOString(), date, timezone) : undefined;
  const doses = day.obligations.map((dose, index) => {
    const at = dose.currentPlannedAt;
    const when = slots[index]!;
    const conflict = at && highlighted?.has(dose.id);
    const time = at ? plannedTime(at, date, timezone) : 'Without a planned slot';
    const node = doseNode(dose.status, when, now);
    const outstanding = dose.status === 'pending' || dose.status === 'delayed';
    const overdue = outstanding && when < now;
    const heading = doseHeadingId(dose.id);
    const instructions = details(dose);
    const planned = 'planned-' + heading;
    const status = 'status-' + heading;
    const tag = dose.status !== 'pending' && <span id={status}><DoseStatusTag day={day} dose={dose} /></span>;
    const elapsed = Math.floor((now - when) / 60000);
    return {
      key: heading, when, time, node, dose, outstanding, instructions,
      rowProps: { 'aria-labelledby': heading, 'aria-describedby': planned + ' ' + status },
      body: <div className="dose-details" data-timing-conflict={conflict ? '' : undefined} tabIndex={conflict ? -1 : undefined}
        role={conflict ? 'group' : undefined} aria-label={conflict
          ? dose.medication.rules.name + ' · Dose ' + dose.ordinal + ' · ' + time + ' · Timing conflict'
          : undefined}>
        <h3 id={heading} tabIndex={-1}><span>{dose.medication.rules.name}</span> <span className="timeline-dose-number">· Dose {dose.ordinal}</span></h3>
        <span id={planned} className="sr-only">{at ? 'Planned ' + time : 'Unscheduled'}</span>
        {instructions && <p>{instructions}</p>}
        {dose.pinnedAt && <p>Time set for {readableTimestamp(dose.pinnedAt, timezone)}</p>}
        {dose.cancellationReason && <p>{dose.cancellationReason}</p>}
        {conflict && <span className="timing-conflict-marker" aria-hidden="true">Timing conflict</span>}
        {dose.status === 'pending' && <span id={status} className={overdue && !today ? 'rail-late' : 'sr-only'}>Not recorded yet</span>}
        {outstanding && tag}
        {overdue && today && <p className="rail-late">{formatDuration(elapsed)} past planned time</p>}
        {overdue && !today && dose.status === 'delayed' && <p className="rail-late">Past planned time</p>}
      </div>,
      actions: <>
        {!outstanding && tag}
        <DoseActions {...controls} day={day} dose={dose} overdue={overdue} />
      </>,
    };
  }).sort((a, b) => a.when - b.when || a.dose.ordinal - b.dose.ordinal || a.dose.id.localeCompare(b.dose.id));
  const events = day.meetings.flatMap(({ id, rules }) => {
    const occurrences = clinicOccurrences(date + 'T' + rules.startTime, timezone);
    return (occurrences.length ? occurrences : [null]).map(start => ({
      key: 'meeting-' + id + (start?.offset ?? ''), when: start?.epochMilliseconds ?? Infinity,
      name: rules.name, time: formatTime(rules.startTime), node: 'event' as const, duration: rules.durationMinutes,
      body: <div className="timeline-dose-row">
        <span className="timeline-medication">{rules.name}</span>
        <span className="timeline-dose-number muted">Event · {rules.durationMinutes} min
          {occurrences.length > 1 && ' · UTC offset ' + start?.offset}
          {!start && ' · Nonexistent local start'}</span>
      </div>,
    }));
  });
  const entries: RailEntry[] = [...doses, ...events];
  const upcoming = doses.filter(row => row.outstanding && Number.isFinite(row.when) && row.when >= now);
  const next = upcoming[0];
  const simultaneous = upcoming.filter(row => row.when === next?.when).length;
  const past = doses.filter(row => row.outstanding && row.when < now).length;
  const unscheduled = doses.filter(row => row.outstanding && !Number.isFinite(row.when)).length;
  const { total, given, last } = dayProgress(day);
  const event = events.filter(row => Number.isFinite(row.when) && row.when >= now).sort((a, b) => a.when - b.when)[0];

  return <div className="daily-columns">
    <div className="timeline-column">
      <a className="nav-link timeline-jump" href="#dose-checklist-heading">Jump to daily timeline</a>
      <section ref={timeline} className="card timeline" aria-labelledby="timeline-heading">
        <header>
          <h2 id="dose-checklist-heading" tabIndex={-1}><span id="timeline-heading">Daily timeline</span></h2>
          <span>{doses.length} {doses.length === 1 ? 'dose' : 'doses'} · {events.length} {events.length === 1 ? 'event' : 'events'}</span>
        </header>
        {!entries.length ? <p className="muted">No doses or events on this day.</p>
          : <DayRail entries={entries} now={now} nowLabel={nowLabel} />}
      </section>
      {children}
    </div>
    <aside className="day-summary" aria-label="Day summary">
      <section className="next-dose">
        <h2>Next planned dose</h2>
        {next ? <>
          <p className="next-time">{next.time}</p>
          <strong>{next.dose.medication.rules.name} · Dose {next.dose.ordinal}</strong>
          {next.instructions && <p>{next.instructions}</p>}
          {simultaneous > 1 && <p>+{simultaneous - 1} more at {next.time}</p>}
        </> : <strong>No upcoming planned doses</strong>}
      </section>
      <section className="card day-progress">
        <div className="day-counts">
          {total > 0 && <div className="given-ring" aria-hidden="true">
            <svg viewBox="0 0 76 76" fill="none" strokeWidth="7">
              <circle cx="38" cy="38" r="32" stroke="var(--line)" />
              <circle cx="38" cy="38" r="32" stroke="var(--pine-500)" pathLength="1" strokeDasharray={given / total + ' 1'} />
            </svg>
            <b>{given}/{total}</b>
          </div>}
          <div>
            <h2>{total ? given + ' of ' + total + ' given' : 'No active doses'}</h2>
            <p>{past} past planned time · {upcoming.length} still to come{unscheduled > 0 && ' · ' + unscheduled + ' unscheduled'}</p>
          </div>
        </div>
        <DaySpread date={date} timezone={timezone} window={day.medicationWindow} doses={doses} events={events} now={today ? now : undefined} />
        <dl>
          {last && <div><dt>Last given</dt><dd>{last.name} · {plannedTime(last.at, date, timezone)}</dd></div>}
          {event && <div><dt>Next event</dt><dd>{event.name} · {plannedTime(new Date(event.when).toISOString(), date, timezone)}</dd></div>}
          <div><dt>Saved schedule</dt><dd>{day.scheduleStatus === 'approved' ? 'Ready' : day.scheduleStatus === 'draft' ? 'Not generated' : 'Needs review'}</dd></div>
        </dl>
      </section>
    </aside>
  </div>;
});
