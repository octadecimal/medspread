import type { Immutable } from '@hookstate/core';
import type { DayPlan, ScheduleProposal, ScheduleResult } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { clinicTimestamp, ClinicTimeField } from './clinic-time';
import { DayDialog } from './day-dialog';
import { useRecordWrite } from './day-store';
import type { DoseDialogSelection } from './dose-checklist';

const resultLabels: Record<ScheduleResult['status'], string> = {
  optimal: 'Proven optimal schedule', feasible: 'Best schedule found', infeasible: 'No feasible schedule',
  'context-required': 'Schedule could not be generated', 'search-limit': 'Search limit reached',
};

function ScheduleIssues({ day, result }: { day: Immutable<DayPlan>; result: ScheduleResult }) {
  const names = new Map(day.medications.map(({ medicationId, rules }) => [medicationId, rules.name]));
  const doses = new Map(day.obligations.map(({ id, medication }) => [id, medication.rules.name]));
  const groups = new Map<string, Set<string>>();
  for (const issue of result.conflicts) {
    const affected = [...issue.medicationIds.map((id) => names.get(id)), ...issue.obligationIds.map((id) => doses.get(id))];
    const label = [...new Set(affected.filter(Boolean))].sort().join(', ') || 'Daily settings';
    const messages = groups.get(label) ?? new Set<string>();
    messages.add(issue.message);
    groups.set(label, messages);
  }
  const unresolved = [...new Set(result.unresolved.map((id) => doses.get(id)).filter(Boolean))].sort();
  return <>
    {[...groups].map(([label, messages]) => <div className="issue-list" key={label}>
      <h3>{label}</h3>
      <ul>{[...messages].map((message) => <li key={message}>{message}</li>)}</ul>
    </div>)}
    {unresolved.length > 0 && <p>Could not place all doses for {unresolved.join(', ')}.</p>}
  </>;
}

export function ScheduleReview({ day, archived, busy, refresh, update }: {
  day: Immutable<DayPlan>; archived: boolean; busy: boolean; refresh: () => void; update: (day: DayPlan) => void;
}) {
  const [completed, setCompleted] = useState<{ result: ScheduleResult; version: number } | null>(null);
  const [generating, setGenerating] = useState(false);
  const write = useRecordWrite(refresh);
  const changing = busy || generating;
  const path = '/days/' + day.id;
  const result = completed?.version === day.version ? completed.result : null;
  const saved = result && day.scheduleStatus === 'approved'
    && (result.status === 'optimal' || result.status === 'feasible') && result.unresolved.length === 0;

  async function generate() {
    if (changing) return;
    setCompleted(null);
    setGenerating(true);
    try {
      const proposal = await write.submit<ScheduleProposal>(path + '/schedule-preview', 'POST', { expectedVersion: day.version });
      if (!proposal) return;
      const { result } = proposal;
      if ((result.status === 'optimal' || result.status === 'feasible') && result.unresolved.length === 0) {
        const updated = await write.submit<DayPlan>(path + '/schedule-apply', 'POST', {
          proposalId: proposal.id, expectedVersion: result.inputVersion,
        });
        if (!updated) return;
        update(updated);
        setCompleted({ result, version: updated.version });
      } else {
        setCompleted({ result, version: result.inputVersion });
      }
    } finally {
      setGenerating(false);
    }
  }

  return <>
    <section className="day-notice day-status" data-status={day.scheduleStatus} aria-label="Schedule status">
      <div role="status">
        <strong>{day.scheduleStatus === 'approved' ? 'Schedule ready' : day.scheduleStatus === 'needs-review' ? 'Schedule needs updating' : 'No schedule generated'}</strong>
        <p>Plans this day independently. Spacing applies within the day.</p>
        {day.scheduleStatus === 'needs-review' && <p>Existing slots are shown until you generate an updated schedule.</p>}
        {day.needsRefresh && <p>Inherited settings have changed. Review them in the Settings tab.</p>}
        {saved && <p>{result.optimalityProven ? 'Proven optimal schedule' : 'Best schedule found. The slots satisfy the rules.'}</p>}
      </div>
      {!archived && <button type="button" className="primary" disabled={changing} onClick={() => void generate()}>Generate schedule</button>}
    </section>
    {generating && <p role="status">Generating schedule...</p>}
    {write.failure && <p className="error" role="alert">{write.error?.status === 409
      ? 'This day changed. Generate again using the refreshed settings.' : write.failure}</p>}
    {result && !saved && <section className="card schedule-review" aria-label="Schedule results">
      <h2>{result.unresolved.length && (result.status === 'optimal' || result.status === 'feasible')
        ? 'Schedule is incomplete' : resultLabels[result.status]}</h2>
      {result.status === 'search-limit' && <p className="muted">The search ended before finding a complete schedule or proving that none exists.</p>}
      <ScheduleIssues day={day} result={result} />
    </section>}
  </>;
}

export function PinDialog({ day, selection, refresh, update, close }: {
  day: Immutable<DayPlan>; selection: DoseDialogSelection; refresh: () => void; update: (day: DayPlan) => void; close: () => void;
}) {
  const [initial] = useState(() => ({ version: day.version, dose: day.obligations.find(({ id }) => id === selection.id)! }));
  const plannedAt = initial.dose.currentPlannedAt;
  const sameDaySlot = plannedAt && clinicTimestamp(plannedAt, day.timezone).startsWith(day.date + ' ') ? plannedAt : null;
  const write = useRecordWrite(refresh);
  const [invalid, setInvalid] = useState(false);
  const stale = initial.version !== day.version || write.error?.status === 409;
  async function save(pinnedAt: string | null) {
    if (stale) return;
    const updated = await write.submit<DayPlan>('/days/' + selection.ownerDayId + '/doses/' + selection.id + '/pin', 'PUT', {
      expectedVersion: initial.version, pinnedAt,
    });
    if (updated) { update(updated); close(); }
  }
  function pin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const instant = String(new FormData(event.currentTarget).get('clinicTimestamp') ?? '');
    setInvalid(!instant);
    if (instant) void save(instant);
  }
  return <DayDialog title="Pin dose slot" trigger={selection.trigger} close={close} busy={write.busy}>
    <p>{initial.dose.medication.rules.name} · Dose {initial.dose.ordinal} · {day.date} · {day.timezone}</p>
    <p className="muted">Choose a half-hour slot. Generate the schedule to update the planned time.</p>
    <form className="dialog-form" onSubmit={pin}>
      <ClinicTimeField label="Pinned clinic time" timezone={day.timezone} date={day.date} initial={initial.dose.pinnedAt ?? sameDaySlot} />
      {invalid && <p role="alert" className="error">Select an existing local time and its offset.</p>}
      {write.failure && <p role="alert" className="error">{write.failure}</p>}
      {stale && <p role="alert" className="error">Close and reopen this dose to review its current pin before editing again.</p>}
      <div className="actions">
        <button className="primary" disabled={stale || write.busy}>Save pin</button>
        {initial.dose.pinnedAt && <button type="button" disabled={stale || write.busy} onClick={() => void save(null)}>Unpin</button>}
      </div>
    </form>
  </DayDialog>;
}
