import type { Immutable } from '@hookstate/core';
import type { AdministrationHistory, DayPlan, DoseObligation } from '@medspread/contracts';
import { useResource } from '../catalog/resource';
import { formatTime } from '../time';
import { clinicOccurrences, clinicTimestamp, plannedTime } from './clinic-time';
import { statusLabels } from './dose-checklist';

function ActualTime({ id, timezone }: { id: string; timezone: string }) {
  const history = useResource<AdministrationHistory | null>('/doses/' + id + '/events', null);
  const record = history.data.get({ noproxy: true });
  const actual = record?.events.find(({ id }) => id === record.effectiveEventId);
  if (history.failure.get()) return <p role="alert">Actual time could not be loaded. <button type="button" onClick={history.retry}>Retry</button></p>;
  if (history.loading.get()) return <p role="status">Loading actual time…</p>;
  if (!actual?.occurredAt) return <p className="muted">Actual time unavailable. Open the dose record for current history.</p>;
  return <p className="actual-time">Actual {clinicTimestamp(actual.occurredAt, timezone, true)}</p>;
}

export function Timeline({ day }: { day: Immutable<DayPlan> }) {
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
          {at ? <><strong>{plannedTime(at, day.date, day.timezone)}</strong>{' '}<span className="timeline-planned muted">planned</span></> : <strong>Without a planned slot</strong>}
        </div>
        <ul>
          {group.map((dose) => <li key={dose.id}>
            <div className="timeline-dose-row">
              <span className="timeline-medication">{dose.medication.rules.name}</span>{' · '}
              <span className="muted">Dose {dose.ordinal}</span>{' · '}
              <span className="timeline-status muted" data-status={dose.status}>{statusLabels[dose.status]}</span>
            </div>
            {dose.status === 'given' && <ActualTime key={day.version} id={dose.id} timezone={day.timezone} />}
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
  return <section className="card timeline" aria-labelledby="timeline-heading">
    <h2 id="timeline-heading">Daily timeline</h2>
    {!entries.length && <p className="muted">No doses or meetings on this day.</p>}
    <ol className="daily-list">
      {entries.map(({ key, content }) => <li key={key}>{content}</li>)}
    </ol>
  </section>;
}
