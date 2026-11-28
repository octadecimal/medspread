import type { Immutable } from '@hookstate/core';
import type { DayEditResult, DayPlan, DoseObligation, ScheduleIssue, ScheduleResult } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { formatTime } from '../time';
import { clinicOccurrences, clinicTimestamp, ClinicTimeField, plannedTime } from './clinic-time';
import { DayDialog } from './day-dialog';
import { saveSchedule, useRecordWrite } from './day-store';
import type { DoseDialogSelection } from './dose-checklist';
import type { useScheduleUpdates } from './schedule-updates';

export type ReviewTarget = { medicationId: string } | { doseId: string } | 'checklist' | 'window' | 'meetings';
export const timingConflictsHeadingId = 'timing-conflicts-heading';
export type TimingConflict = { medicationId: string; name: string; doses: string; plannedDoseIds: string[]; target: ReviewTarget };
export type TimingConflictReview = { result: ScheduleResult; rows: TimingConflict[] };

const timingRules = new Set<ScheduleIssue['ruleId']>([
  'clinic-window', 'medication-window', 'meeting', 'fixed-time', 'pinned-time', 'past-slot',
  'minimum-interval', 'maximum-interval', 'pair-separation',
]);

function doseOrdinals(ordinals: Set<number>) {
  const ranges: number[][] = [];
  for (const ordinal of [...ordinals].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last.at(-1)! + 1 === ordinal) last.push(ordinal);
    else ranges.push([ordinal]);
  }
  return ranges.map((range) => range.length === 1 ? String(range[0]) : `${range[0]}–${range.at(-1)}`).join(', ');
}

function pinReviewDose(doses: readonly Immutable<DoseObligation>[]) {
  const outstanding = doses.filter(({ status }) => status === 'pending' || status === 'delayed');
  return outstanding.find(({ pinnedAt }) => pinnedAt) ?? outstanding[0];
}

function splitScheduleConflicts(day: Immutable<DayPlan>, conflicts: ScheduleIssue[]) {
  const byDose = new Map(day.obligations.filter(({ status }) => status === 'pending' || status === 'delayed')
    .map((dose) => [dose.id, dose]));
  const medicationIds = new Set(day.medications.map(({ medicationId }) => medicationId));
  const timing = new Map<string, {
    name: string; ordinals: Set<number>; plannedDoseIds: Set<string>; target: ReviewTarget; priority: number;
  }>();
  const other: ScheduleIssue[] = [];
  for (const issue of conflicts) {
    const doses = timingRules.has(issue.ruleId) ? issue.obligationIds.flatMap((id) => byDose.get(id) ?? []) : [];
    if (!doses.length) {
      other.push(issue);
      continue;
    }
    for (const { id, ordinal, medication, currentPlannedAt } of doses) {
      const { medicationId } = medication;
      let group = timing.get(medicationId);
      if (!group) {
        group = { name: medication.rules.name, ordinals: new Set(), plannedDoseIds: new Set(),
          target: medicationIds.has(medicationId) ? { medicationId } : 'window', priority: 0 };
        timing.set(medicationId, group);
      }
      group.ordinals.add(ordinal);
      if (currentPlannedAt) group.plannedDoseIds.add(id);
      if (issue.ruleId === 'pinned-time' && group.priority < 3) {
        const pinned = pinReviewDose(doses.filter((dose) => dose.medication.medicationId === medicationId));
        group.target = pinned ? { doseId: pinned.id } : 'checklist';
        group.priority = 3;
      } else if (issue.ruleId === 'meeting' && group.priority < 2) {
        group.target = 'meetings';
        group.priority = 2;
      } else if (issue.ruleId === 'clinic-window' && group.priority < 1) {
        group.target = 'window';
        group.priority = 1;
      }
    }
  }
  const rows: TimingConflict[] = [...timing].sort(([, a], [, b]) => a.name.localeCompare(b.name))
    .map(([medicationId, { name, ordinals, plannedDoseIds, target }]) => ({
      medicationId, name, doses: `${ordinals.size === 1 ? 'Dose' : 'Doses'} ${doseOrdinals(ordinals)}`,
      plannedDoseIds: [...plannedDoseIds], target,
    }));
  return { rows, other };
}

function ScheduleIssues({ day, conflicts, review }: {
  day: Immutable<DayPlan>; conflicts: ScheduleIssue[]; review?: (target: ReviewTarget) => void;
}) {
  const medications = new Map(day.medications.map((entry) => [entry.medicationId, entry]));
  const doses = new Map(day.obligations.map((dose) => [dose.id, dose]));
  const groups = new Map<string, { name: string; ordinals: Set<number>; messages: Set<string>; actions: Map<string, ReviewTarget> }>();
  for (const issue of conflicts) {
    const affectedDoses = issue.obligationIds.flatMap((id) => doses.get(id) ?? []);
    const affected = new Map(affectedDoses.map(({ medication }) => [medication.medicationId, medication.rules.name]));
    for (const id of issue.medicationIds) {
      const medication = medications.get(id);
      if (medication) affected.set(id, medication.rules.name);
    }
    if (!affected.size) {
      if (issue.ruleId === 'meeting') affected.set('#meetings', 'Day meetings');
      else if (issue.ruleId === 'pinned-time') affected.set('#checklist', 'Dose checklist');
      else affected.set('#settings', 'Daily settings');
    }
    for (const [id, name] of affected) {
      const group = groups.get(id) ?? { name, ordinals: new Set<number>(), messages: new Set<string>(), actions: new Map<string, ReviewTarget>() };
      const groupDoses = affectedDoses.filter(({ medication }) => medication.medicationId === id);
      for (const { ordinal } of groupDoses) group.ordinals.add(ordinal);
      const related = [...affected].filter(([otherId]) => id !== otherId).map(([, otherName]) => otherName);
      group.messages.add(related.length ? `${issue.message} Also involves ${related.join(', ')}.` : issue.message);
      if (issue.ruleId === 'meeting') group.actions.set('Review day meetings', 'meetings');
      else if (issue.ruleId === 'pinned-time') {
        const dose = pinReviewDose(groupDoses);
        if (dose) group.actions.set(`Review dose ${dose.ordinal} time`, { doseId: dose.id });
        else group.actions.set('Review dose checklist', 'checklist');
      } else if (medications.has(id)) group.actions.set('Review ' + name, { medicationId: id });
      else group.actions.set('Review daily settings', 'window');
      groups.set(id, group);
    }
  }
  const entries = [...groups].sort(([, a], [, b]) => a.name.localeCompare(b.name));
  return <>
    {entries.map(([id, { name, ordinals, messages, actions }], index) => <div className="issue-list" key={id}>
      <h3>{name}{ordinals.size ? ` · ${ordinals.size === 1 ? 'Dose' : 'Doses'} ${doseOrdinals(ordinals)}` : ''}</h3>
      <ul>{[...messages].map((message) => <li key={message}>{message}</li>)}</ul>
      {review && <>
        {[...actions.values()].some((target) => target === 'checklist' || (typeof target === 'object' && 'doseId' in target))
          && <p>Use Set dose time or Edit dose time in the dose checklist.</p>}
        <div className="actions">
          {[...actions].map(([label, target], actionIndex) => <button type="button" key={label}
            className={index === 0 && actionIndex === 0 ? 'primary' : undefined} onClick={() => review(target)}>{label}</button>)}
        </div>
      </>}
    </div>)}
    {review && entries.length === 0 &&
      <button type="button" className="primary" onClick={() => review('window')}>Review daily settings</button>}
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

export function useScheduleReview({ day: currentDay, archived, busy, onScheduleTab, refresh, schedule, review, timingHref }: {
  day: Immutable<DayPlan> | null; archived: boolean; busy: boolean; onScheduleTab: boolean; refresh: () => void;
  schedule: ReturnType<typeof useScheduleUpdates>; review: (target: ReviewTarget) => void; timingHref: string;
}) {
  const [completed, setCompleted] = useState<{ result: ScheduleResult; version: number } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [adjusting, setAdjusting] = useState<{ trigger: HTMLElement; initial?: string; attempted?: boolean } | null>(null);
  const [attempt, setAttempt] = useState<{ version: number; scheduleFrom?: string }>();
  const [invalid, setInvalid] = useState(false);
  const write = useRecordWrite(refresh);
  if (!currentDay) return { notice: null, timing: null };
  const day = currentDay;
  const changing = busy || generating;
  const result = completed?.version === day.version ? completed.result : null;
  const saved = result && day.scheduleStatus === 'approved'
    && (result.status === 'optimal' || result.status === 'feasible') && result.unresolved.length === 0;

  async function generate(scheduleFrom?: string) {
    if (changing) return;
    setAttempt({ version: day.version, scheduleFrom });
    setCompleted(null);
    setGenerating(true);
    try {
      const proposal = await saveSchedule(write.submit, day.id, day.version, { scheduleFrom }, () => schedule.isCurrent(day.id, day.version));
      if (!proposal) return;
      const { result, updated, attemptedApply } = proposal;
      if (updated) {
        if (!schedule.manualSaved(updated)) return;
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
  const autoFailure = schedule.busy ? undefined : schedule.failure;
  const manualFailure = attempt && (attempt.version === day.version || (write.error?.status === 409 && day.scheduleStatus === 'needs-review' && !autoFailure))
    ? write.failure : '';
  const manualResult = result && !saved ? result : null;
  const autoResult = autoFailure?.result?.inputVersion === day.version ? autoFailure.result : undefined;
  const problems = manualResult ?? (manualFailure ? undefined : autoResult);
  const needsReview = Boolean(manualFailure || problems || autoFailure || day.scheduleStatus === 'needs-review');
  const adjustmentReview = Boolean(adjusting?.attempted && (manualFailure || manualResult));
  const stale = Boolean(manualFailure && write.error?.status === 409);
  const message = stale ? 'This day changed. Generate again using the refreshed settings.' : manualFailure || (!manualResult && autoFailure?.message);

  function openAdjustment(trigger: HTMLElement, initial = suggestedResume(day)) {
    setInvalid(false);
    setAdjusting({ trigger, initial });
  }

  function reviewSettings(target: ReviewTarget) {
    setAdjusting(null);
    review(target);
  }

  const reviewDetails = <div role="status">
    {autoFailure?.savedChange && <p><strong>{autoFailure.savedChange}</strong></p>}
    {(manualFailure || manualResult || autoFailure) && problems?.status !== 'search-limit' && <p>The schedule couldn’t be updated.</p>}
    {day.obligations.some(({ currentPlannedAt }) => currentPlannedAt) && <p>Previous scheduled times are still shown.</p>}
    {message && <p>{message}</p>}
    {problems?.status === 'search-limit' && <p>The search ended before finding a complete schedule or proving that none exists.</p>}
  </div>;
  const qualifyingResult = !generating && problems && problems.status !== 'search-limit' ? problems : null;
  const split = qualifyingResult && splitScheduleConflicts(day, qualifyingResult.conflicts);
  const timing = qualifyingResult && split?.rows.length ? { result: qualifyingResult, rows: split.rows } : null;
  const issueReview = archived || changing ? undefined : reviewSettings;
  const issues = split && (!timing || split.other.length > 0)
    && <ScheduleIssues day={day} conflicts={split.other} review={issueReview} />;
  const retryManual = Boolean(manualFailure && !stale || manualResult?.status === 'search-limit');
  const retryAutomatic = autoFailure && !autoFailure.fullDayRetry && (!autoFailure.result || autoResult?.status === 'search-limit');
  const manualReview = Boolean(manualFailure || manualResult);

  let reviewAction;
  if (manualReview) {
    if (onScheduleTab || manualFailure) {
      reviewAction = retryManual
        ? <button type="button" className="primary" disabled={changing} onClick={() => void generate(attempt?.scheduleFrom)}>Retry schedule update</button>
        : attempt?.scheduleFrom
        ? <button type="button" disabled={changing} onClick={(event) => openAdjustment(event.currentTarget, attempt.scheduleFrom)}>Adjust remaining day</button>
        : <button type="button" className={problems ? undefined : 'primary'} disabled={changing} onClick={() => void generate()}>Generate schedule</button>;
    }
  } else if (retryAutomatic) {
    reviewAction = <button type="button" className="primary" disabled={changing} onClick={schedule.retry}>Retry schedule update</button>;
  } else if (!autoFailure?.administrationScoped || autoFailure.fullDayRetry) {
    reviewAction = <button type="button" className={problems ? undefined : 'primary'} disabled={changing}
      onClick={schedule.recalculateRemaining}>Recalculate all remaining doses</button>;
  }
  const offerGenerate = !manualReview || attempt?.scheduleFrom !== undefined;
  const offerAdjustment = !manualReview || attempt?.scheduleFrom === undefined;

  const scheduleWarnings = saved && !!result.warnings?.length && <ul className="issue-list" aria-label="Schedule warnings">
    {result.warnings.map(({ message, medicationIds }) => <li key={medicationIds.join(',') + message}>{message}</li>)}
  </ul>;

  const notice = <>
    {needsReview ? <section className="day-notice" aria-label="Schedule needs review" hidden={adjustmentReview}>
      <h2>Schedule needs review</h2>
      {reviewDetails}
      {issues}
      {timing && <Link className="nav-link" to={timingHref}>View timing conflicts</Link>}
      {day.scheduleFrom && onScheduleTab && <p>Schedule from {plannedTime(day.scheduleFrom, day.date, day.timezone)}</p>}
      {day.needsRefresh && onScheduleTab && <p>Inherited settings have changed. Review them in the Settings tab.</p>}
      {!archived && <>
        {reviewAction && <div className="actions">{reviewAction}</div>}
        {onScheduleTab && <details className="mt-2">
          <summary>Schedule options</summary>
          <div className="actions mt-2">
            {offerGenerate && <button type="button" disabled={changing} onClick={() => void generate()}>Generate schedule</button>}
            {offerAdjustment && <button type="button" disabled={changing}
              onClick={(event) => openAdjustment(event.currentTarget)}>Adjust remaining day</button>}
          </div>
        </details>}
      </>}
    </section> : onScheduleTab && <section className="day-notice day-status" data-status={day.scheduleStatus} aria-label="Schedule status">
      <div role="status">
        <strong>{day.scheduleStatus === 'approved' ? 'Schedule ready' : 'No schedule generated'}</strong>
        <p>Plans this day independently. Spacing applies within the day.</p>
        {day.scheduleFrom && <p>Schedule from {plannedTime(day.scheduleFrom, day.date, day.timezone)}</p>}
        {day.needsRefresh && <p>Inherited settings have changed. Review them in the Settings tab.</p>}
        {saved && <p>{result.optimalityProven ? 'Proven optimal schedule' : 'Best schedule found. The slots satisfy the rules.'}</p>}
        {scheduleWarnings}
      </div>
      {!archived && <div className="actions">
        <button type="button" className="primary" disabled={changing} onClick={() => void generate()}>Generate schedule</button>
        <button type="button" disabled={changing} onClick={(event) => openAdjustment(event.currentTarget)}>Adjust remaining day</button>
      </div>}
    </section>}
    {!adjusting && progress}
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
          {adjustmentReview && <section className="day-notice" aria-label="Schedule needs review">
            <h3>Schedule needs review</h3>
            {reviewDetails}
            {qualifyingResult && <ScheduleIssues day={day} conflicts={qualifyingResult.conflicts} review={issueReview} />}
          </section>}
        </>}
        <button className={manualResult && adjustmentReview && manualResult.status !== 'search-limit' ? undefined : 'primary'} disabled={changing}>
          {adjustmentReview && retryManual ? 'Retry schedule update' : 'Update remaining schedule'}
        </button>
      </form>
    </DayDialog>}
  </>;
  return { notice, timing };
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
