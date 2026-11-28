import type { Immutable } from '@hookstate/core';
import type { DayPlan, DoseObligation } from '@medspread/contracts';
import { memo, useLayoutEffect, useRef } from 'react';
import { formatTime } from '../time';
import { clinicOccurrences, plannedTime } from './clinic-time';
import { DoseStatusTag } from './dose-checklist';

export const Timeline = memo(function Timeline({ day, highlighted }: { day: Immutable<DayPlan>; highlighted?: ReadonlySet<string> }) {
  const timeline = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!highlighted) return;
    const first = timeline.current?.querySelector<HTMLElement>('[data-timing-conflict]');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView?.({ block: 'center' });
  }, [highlighted]);
  const slots = new Map<string | null, Immutable<DoseObligation>[]>();
  for (const dose of day.obligations) {
    const at = dose.currentPlannedAt;
    const group = slots.get(at) ?? [];
    group.push(dose);
    slots.set(at, group);
  }
  const entries = [
    ...[...slots].map(([at, group]) => ({
      key: 'slot-' + at, when: at ? Date.parse(at) : Infinity, className: undefined,
      content: <>
        <div className="timeline-slot-heading">
          {at ? <strong>{plannedTime(at, day.date, day.timezone)}</strong> : <strong>Without a planned slot</strong>}
        </div>
        <ul>
          {group.map((dose) => {
            const conflict = at && highlighted?.has(dose.id);
            return <li key={dose.id}>
              <div className="timeline-dose-row" data-timing-conflict={conflict ? '' : undefined} tabIndex={conflict ? -1 : undefined}
                role={conflict ? 'group' : undefined} aria-label={conflict
                  ? `${dose.medication.rules.name} · Dose ${dose.ordinal} · ${plannedTime(at, day.date, day.timezone)} · Timing conflict`
                  : undefined}>
                <span className="timeline-medication">{dose.medication.rules.name}</span>
                <span className="timeline-dose-number muted">Dose {dose.ordinal}</span>
                {conflict && <span className="timing-conflict-marker" aria-hidden="true">Timing conflict</span>}
                <DoseStatusTag day={day} dose={dose} />
              </div>
            </li>;
          })}
        </ul>
      </>,
    })),
    ...day.meetings.flatMap(({ id, rules }) => {
      const occurrences = clinicOccurrences(day.date + 'T' + rules.startTime, day.timezone);
      return (occurrences.length ? occurrences : [null]).map((start) => ({
        key: 'meeting-' + id + (start?.offset ?? ''),
        when: start?.epochMilliseconds ?? Infinity,
        className: '-mx-3 bg-indigo-50 px-3',
        content: <>
          <div className="timeline-slot-heading"><strong>{formatTime(rules.startTime)}</strong></div>
          <div className="timeline-dose-row">
            <span className="timeline-medication">{rules.name}</span>
            <span className="timeline-dose-number muted">Meeting · {rules.durationMinutes} min
              {occurrences.length > 1 && ' · UTC offset ' + start?.offset}
              {!start && ' · Nonexistent local start'}</span>
          </div>
        </>,
      }));
    }),
  ].sort((a, b) => a.when - b.when);
  return <>
    <a className="nav-link dose-checklist-jump" href="#dose-checklist-heading">Jump to dose checklist</a>
    <section ref={timeline} className="card timeline" aria-labelledby="timeline-heading">
      <h2 id="timeline-heading">Daily timeline</h2>
      {!entries.length && <p className="muted">No doses or meetings on this day.</p>}
      <ol className="daily-list">
        {entries.map(({ key, className, content }) => <li key={key} className={className}>{content}</li>)}
      </ol>
    </section>
  </>;
});
