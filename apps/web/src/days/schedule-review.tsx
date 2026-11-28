import type { Immutable } from '@hookstate/core';
import type { DayEditResult, DayPlan, ScheduleResult } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { formatTime } from '../time';
import { clinicOccurrences, clinicTimestamp, ClinicTimeField, plannedTime } from './clinic-time';
import { DayDialog } from './day-dialog';
import { saveSchedule, useRecordWrite } from './day-store';
import type { DoseDialogSelection } from './dose-checklist';

const resultLabels: Record<ScheduleResult['status'], string> = {
  optimal: 'Proven optimal schedule', feasible: 'Best schedule found', infeasible: 'Schedule needs review',
  'context-required': 'Schedule could not be generated', 'search-limit': 'Search limit reached',
};

function ScheduleIssues({ day, result }: { day: Immutable<DayPlan>; result: ScheduleResult }) {
  const names = new Map(day.medications.map(({ medicationId, rules }) => [medicationId, rules.name]));
  const doses = new Map(day.obligations.map((dose) => [dose.id, dose]));
  const doseLabel = ({ ordinal, medication }: Immutable<DayPlan['obligations'][number]>) =>
    medication.rules.name + ' · Dose ' + ordinal;
  const groups = new Map<string, Set<string>>();
  for (const issue of result.conflicts) {
    const affectedDoses = issue.obligationIds.flatMap((id) => doses.get(id) ?? []);
    const covered = new Set(affectedDoses.map(({ medication }) => medication.medicationId));
    const affected = [...affectedDoses.map(doseLabel), ...issue.medicationIds.filter((id) => !covered.has(id)).map((id) => names.get(id))];
    const label = [...new Set(affected.filter(Boolean))].sort().join(', ') || 'Daily settings';
    const messages = groups.get(label) ?? new Set<string>();
    messages.add(issue.message);
    groups.set(label, messages);
  }
  const unresolved = [...new Set(result.unresolved.flatMap((id) => doses.get(id) ?? []).map(doseLabel))].sort();
  return <>
    {[...groups].map(([label, messages]) => <div className="issue-list" key={label}>
      <h3>{label}</h3>
      <ul>{[...messages].map((message) => <li key={message}>{message}</li>)}</ul>
    </div>)}
    {unresolved.length > 0 && <p>Could not place all doses for {unresolved.join(', ')}.</p>}
  </>;
}

export function ScheduleProblems({ day, result }: { day: Immutable<DayPlan>; result: ScheduleResult }) {
  return <>
    <h2>{result.unresolved.length && (result.status === 'optimal' || result.status === 'feasible')
      ? 'Schedule is incomplete' : resultLabels[result.status]}</h2>
    {result.status === 'search-limit' && <p className="muted">The search ended before finding a complete schedule or proving that none exists.</p>}
    <ScheduleIssues day={day} result={result} />
    {!!result.warnings?.length && <ul className="issue-list" aria-label="Schedule warnings">
      {result.warnings.map(({ message, medicationIds }) => <li key={medicationIds.join(',') + message}>{message}</li>)}
    </ul>}
  </>;
}

function suggestedResume({ scheduleFrom, date, timezone, medicationWindow }: Immutable<DayPlan>) {
  const now = new Date().toISOString();
  const today = clinicTimestamp(now, timezone).startsWith(date + ' ');
  const start = today ? Date.parse(now) : clinicOccurrences(date + 'T' + medicationWindow.start, timezone)[0]?.epochMilliseconds;
  const latest = Math.max(start ?? -Infinity, scheduleFrom ? Date.parse(scheduleFrom) : -Infinity);
  if (!Number.isFinite(latest)) return undefined;
  const rounded = new Date(Math.ceil(latest / 60_000) * 60_000).toISOString();
  return clinicTimestamp(rounded, timezone).startsWith(date + ' ') ? rounded : undefined;
}

export function ScheduleReview({ day, archived, busy, refresh, update, isCurrent }: {
  day: Immutable<DayPlan>; archived: boolean; busy: boolean; refresh: () => void;
  update: (day: DayPlan) => boolean; isCurrent: (id: string, version: number) => boolean;
}) {
  const [completed, setCompleted] = useState<{ result: ScheduleResult; version: number } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [adjusting, setAdjusting] = useState<{ trigger: HTMLElement; initial?: string; attempted?: boolean } | null>(null);
  const [adjustmentAttempt, setAdjustmentAttempt] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const write = useRecordWrite(refresh);
  const changing = busy || generating;
  const result = completed?.version === day.version ? completed.result : null;
  const saved = result && day.scheduleStatus === 'approved'
    && (result.status === 'optimal' || result.status === 'feasible') && result.unresolved.length === 0;

  async function generate(scheduleFrom?: string) {
    if (changing) return;
    setAdjustmentAttempt(scheduleFrom !== undefined);
    setCompleted(null);
    setGenerating(true);
    try {
      const proposal = await saveSchedule(write.submit, day.id, day.version, { scheduleFrom }, () => isCurrent(day.id, day.version));
      if (!proposal) return;
      const { result, updated, attemptedApply } = proposal;
      if (updated) {
        if (!update(updated)) return;
        setCompleted({ result, version: updated.version });
        if (scheduleFrom !== undefined) setAdjusting(null);
      } else if (!attemptedApply) {
        setCompleted({ result, version: result.inputVersion });
      }
    } finally {
      setGenerating(false);
    }
  }

  function adjust(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const instant = String(new FormData(event.currentTarget).get('clinicTimestamp') ?? '');
    setInvalid(!instant);
    if (instant) {
      setAdjusting((current) => current && { ...current, attempted: true });
      void generate(instant);
    }
  }

  const progress = generating && <p role="status">Generating schedule...</p>;
  const failure = write.failure && <p className="error" role="alert">{write.error?.status === 409
    ? 'This day changed. Generate again using the refreshed settings.' : write.failure}</p>;
  const problems = result && !saved && <ScheduleProblems day={day} result={result} />;

  return <>
    <section className="day-notice day-status" data-status={day.scheduleStatus} aria-label="Schedule status">
      <div role="status">
        <strong>{day.scheduleStatus === 'approved' ? 'Schedule ready' : day.scheduleStatus === 'needs-review' ? 'Schedule needs updating' : 'No schedule generated'}</strong>
        <p>Plans this day independently. Spacing applies within the day.</p>
        {day.scheduleFrom && <p>Schedule from {plannedTime(day.scheduleFrom, day.date, day.timezone)}</p>}
        {day.scheduleStatus === 'needs-review' && <p>Existing slots stay in place until a complete update is saved.</p>}
        {day.needsRefresh && <p>Inherited settings have changed. Review them in the Settings tab.</p>}
        {saved && <p>{result.optimalityProven ? 'Proven optimal schedule' : 'Best schedule found. The slots satisfy the rules.'}</p>}
        {saved && !!result.warnings?.length && <ul className="issue-list" aria-label="Schedule warnings">
          {result.warnings.map(({ message, medicationIds }) => <li key={medicationIds.join(',') + message}>{message}</li>)}
        </ul>}
      </div>
      {!archived && <div className="actions">
        <button type="button" className="primary" disabled={changing} onClick={() => void generate()}>Generate schedule</button>
        <button type="button" disabled={changing} onClick={(event) => {
          setInvalid(false);
          setAdjusting({ trigger: event.currentTarget, initial: suggestedResume(day) });
        }}>Adjust remaining day</button>
      </div>}
    </section>
    {!adjustmentAttempt && <>
      {progress}
      {failure}
      {problems && <section className="card schedule-review" aria-label="Schedule results">{problems}</section>}
    </>}
    {adjusting && <DayDialog title="Adjust remaining day" trigger={adjusting.trigger} close={() => setAdjusting(null)} busy={generating}>
      <p>End of day remains {formatTime(day.medicationWindow.end)}.</p>
      <p className="muted">Set a later start for the remaining doses on this day.</p>
      <form className="dialog-form" onSubmit={adjust}>
        <fieldset disabled={generating}>
          <ClinicTimeField label="Resume medications at" timezone={day.timezone} date={day.date} initial={adjusting.initial} step={60} />
        </fieldset>
        {invalid && <p role="alert" className="error">Select an existing local time and its offset.</p>}
        {adjusting.attempted && <>
          {progress}
          {failure}
          {problems && <div role="status">{problems}</div>}
        </>}
        <button className="primary" disabled={changing}>Update remaining schedule</button>
      </form>
    </DayDialog>}
  </>;
}

export function PinDialog({ day, selection, refresh, update, close }: {
  day: Immutable<DayPlan>; selection: DoseDialogSelection; refresh: () => void; update: (day: DayEditResult) => void; close: () => void;
}) {
  const [initial] = useState(() => ({ version: day.version, dose: day.obligations.find(({ id }) => id === selection.id)! }));
  const plannedAt = initial.dose.currentPlannedAt;
  const sameDaySlot = plannedAt && clinicTimestamp(plannedAt, day.timezone).startsWith(day.date + ' ') ? plannedAt : null;
  const write = useRecordWrite(refresh);
  const [invalid, setInvalid] = useState(false);
  const stale = initial.version !== day.version || write.error?.status === 409;
  async function save(pinnedAt: string | null) {
    if (stale) return;
    const updated = await write.submit<DayEditResult>('/days/' + selection.ownerDayId + '/doses/' + selection.id + '/pin', 'PUT', {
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
  return <DayDialog title="Set dose time" trigger={selection.trigger} close={close} busy={write.busy}>
    <p>{initial.dose.medication.rules.name} · Dose {initial.dose.ordinal} · {day.date} · {day.timezone}</p>
    <p className="muted">Choose a half-hour slot for this dose. {day.scheduleStatus === 'draft'
      ? 'The time will be used when you generate this day’s schedule.'
      : 'Saving a change updates the remaining schedule.'}</p>
    <form className="dialog-form" onSubmit={pin}>
      <ClinicTimeField label="Planned time" timezone={day.timezone} date={day.date} initial={initial.dose.pinnedAt ?? sameDaySlot} />
      {invalid && <p role="alert" className="error">Select an existing local time and its offset.</p>}
      {write.failure && <p role="alert" className="error">{write.failure}</p>}
      {stale && <p role="alert" className="error">Close and reopen this dialog to review the current dose time before editing again.</p>}
      <div className="actions">
        <button className="primary" disabled={stale || write.busy}>Save time</button>
        {initial.dose.pinnedAt && <button type="button" disabled={stale || write.busy} onClick={() => void save(null)}>Use automatic scheduling</button>}
      </div>
    </form>
  </DayDialog>;
}
