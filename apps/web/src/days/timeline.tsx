import type { Immutable } from '@hookstate/core';
import type { DayPlan } from '@medspread/contracts';
import { memo, useLayoutEffect, useRef } from 'react';
import { formatTime } from '../time';
import { clinicOccurrences, plannedTime } from './clinic-time';
import { DayRail, doseNode, type RailEntry } from './day-rail';
import { DaySpread } from './day-spread';
import { clinicDate } from './day-store';
import { useDisplayClock } from './display-clock';
import { DoseStatusTag } from './dose-checklist';

export const Timeline = memo(function Timeline({ day, highlighted }: { day: Immutable<DayPlan>; highlighted?: ReadonlySet<string> | undefined }) {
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
    const elapsed = Math.floor((now - when) / 60000);
    return {
      key: 'dose-' + dose.id, when, time, node,
      body: <div className="timeline-dose-row" data-timing-conflict={conflict ? '' : undefined} tabIndex={conflict ? -1 : undefined}
        role={conflict ? 'group' : undefined} aria-label={conflict
          ? dose.medication.rules.name + ' · Dose ' + dose.ordinal + ' · ' + time + ' · Timing conflict'
          : undefined}>
        <span className="timeline-medication">{dose.medication.rules.name}</span>
        <span className="timeline-dose-number muted">Dose {dose.ordinal}</span>
        {conflict && <span className="timing-conflict-marker" aria-hidden="true">Timing conflict</span>}
        {dose.status === 'pending'
          ? <span className={node === 'overdue' && !today ? 'rail-late' : 'sr-only'}>Not recorded yet</span>
          : <DoseStatusTag day={day} dose={dose} />}
        {today && node === 'overdue' && <p className="rail-late">{elapsed || '<1'} min past planned time</p>}
      </div>,
    };
  });
  const events = day.meetings.flatMap(({ id, rules }) => {
    const occurrences = clinicOccurrences(date + 'T' + rules.startTime, timezone);
    return (occurrences.length ? occurrences : [null]).map(start => ({
      key: 'meeting-' + id + (start?.offset ?? ''), when: start?.epochMilliseconds ?? Infinity,
      time: formatTime(rules.startTime), node: 'event' as const, duration: rules.durationMinutes,
      body: <div className="timeline-dose-row">
        <span className="timeline-medication">{rules.name}</span>
        <span className="timeline-dose-number muted">Event · {rules.durationMinutes} min
          {occurrences.length > 1 && ' · UTC offset ' + start?.offset}
          {!start && ' · Nonexistent local start'}</span>
      </div>,
    }));
  });
  const entries: RailEntry[] = [...doses, ...events];
  return <>
    <a className="nav-link dose-checklist-jump" href="#dose-checklist-heading">Jump to dose checklist</a>
    <section ref={timeline} className="card timeline" aria-labelledby="timeline-heading">
      <h2 id="timeline-heading">Daily timeline</h2>
      {!entries.length ? <p className="muted">No doses or events on this day.</p> : <>
        <DaySpread date={date} timezone={timezone} window={day.medicationWindow} doses={doses} events={events} now={today ? now : undefined} />
        <DayRail entries={entries} now={now} nowLabel={nowLabel} />
      </>}
    </section>
  </>;
});
