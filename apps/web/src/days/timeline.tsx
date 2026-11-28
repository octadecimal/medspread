import type { Immutable } from '@hookstate/core';
import type { DayPlan, DoseObligation } from '@medspread/contracts';
import { memo } from 'react';
import { formatTime } from '../time';
import { clinicOccurrences, plannedTime } from './clinic-time';
import { statusLabels } from './dose-checklist';

export const Timeline = memo(function Timeline({ day }: { day: Immutable<DayPlan> }) {
  const slots = new Map<string | null, Immutable<DoseObligation>[]>();
  for (const dose of day.obligations) {
    const at = dose.currentPlannedAt;
    const group = slots.get(at) ?? [];
    group.push(dose);
    slots.set(at, group);
  }
  const entries = [
    ...[...slots].map(([at, group]) => ({
      key: 'slot-' + at, when: at ? Date.parse(at) : Infinity,
      content: <>
        <div className="timeline-slot-heading">
          {at ? <strong>{plannedTime(at, day.date, day.timezone)}</strong> : <strong>Without a planned slot</strong>}
        </div>
        <ul>
          {group.map((dose) => <li key={dose.id}>
            <div className="timeline-dose-row">
              <span className="timeline-medication">{dose.medication.rules.name}</span>
              <span className="timeline-dose-number muted">Dose {dose.ordinal}</span>
              <span className="status-tag" data-status={dose.status}>{statusLabels[dose.status]}</span>
            </div>
          </li>)}
        </ul>
      </>,
    })),
    ...day.meetings.flatMap(({ id, rules }) => {
      const occurrences = clinicOccurrences(day.date + 'T' + rules.startTime, day.timezone);
      return (occurrences.length ? occurrences : [null]).map((start) => ({
        key: 'meeting-' + id + (start?.offset ?? ''),
        when: start?.epochMilliseconds ?? Infinity,
        content: <div className="meeting-block">
          <strong>{formatTime(rules.startTime)} · {rules.name}</strong>
          <p>Meeting · {rules.durationMinutes} min
            {occurrences.length > 1 && ' · UTC offset ' + start?.offset}
            {!start && ' · Nonexistent local start'}</p>
        </div>,
      }));
    }),
  ].sort((a, b) => a.when - b.when);
  return <>
    <a className="nav-link dose-checklist-jump" href="#dose-checklist-heading">Jump to dose checklist</a>
    <section className="card timeline" aria-labelledby="timeline-heading">
      <h2 id="timeline-heading">Daily timeline</h2>
      {!entries.length && <p className="muted">No doses or meetings on this day.</p>}
      <ol className="daily-list">
        {entries.map(({ key, content }) => <li key={key}>{content}</li>)}
      </ol>
    </section>
  </>;
});
