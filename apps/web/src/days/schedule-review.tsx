import type { Immutable } from '@hookstate/core';
import type { DayEditResult, DayPlan, ScheduleIssue, ScheduleResult } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { formatTime } from '../time';
import { clinicOccurrences, clinicTimestamp, ClinicTimeField, plannedTime } from './clinic-time';
import { DayDialog } from './day-dialog';
import { saveSchedule, useRecordWrite } from './day-store';
import type { DoseDialogSelection } from './dose-checklist';
import { doseOrdinals, pinReviewDose, ScheduleIssues } from './schedule-problems';
import type { useScheduleUpdates } from './schedule-updates';
import { WhatIfSchedule } from './what-if-schedule';

export type ReviewTarget = { medicationId: string } | { doseId: string } | 'checklist' | 'window' | 'meetings';
export const timingConflictsHeadingId = 'timing-conflicts-heading';
export type TimingConflict = { medicationId: string; name: string; doses: string; plannedDoseIds: string[]; target: ReviewTarget };
export type TimingConflictReview = { result: ScheduleResult; rows: TimingConflict[] };

const timingRules = new Set<ScheduleIssue['ruleId']>([
  'clinic-window', 'medication-window', 'meeting', 'fixed-time', 'pinned-time', 'past-slot',
  'minimum-interval', 'maximum-interval', 'pair-separation',
]);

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

// Until this instant a plan can't start late, so it covers the whole day. Matches the API's automatic run.
function planningCutoff({ date, timezone, medicationWindow: { start, end } }: Immutable<DayPlan>) {
  const slots = Array.from({ length: 48 }, (_, index) => {
    const time = String(Math.floor(index / 2)).padStart(2, '0') + (index % 2 ? ':30' : ':00');
    return clinicOccurrences(date + 'T' + time, timezone).map(({ epochMilliseconds }) => ({ time, epochMilliseconds }));
  }).flat().sort((a, b) => a.epochMilliseconds - b.epochMilliseconds);
  const dayStart = slots[0]?.epochMilliseconds ?? 0;
  const opens = slots.find(({ time }) => start <= time && time <= end)?.epochMilliseconds ?? dayStart;
  // A window that opens at midnight has no time ahead of it, so the first half hour counts as before it.
  return Math.max(opens, dayStart + 30 * 60_000);
}

// A schedule first made today starts from now, so none of its doses starts out late.
function startOfFirstPlan(day: Immutable<DayPlan>) {
  const { scheduleStatus, date, timezone } = day;
  if (scheduleStatus !== 'draft') return undefined;
  const now = Date.now();
  const onDay = (time: number) => clinicTimestamp(new Date(time).toISOString(), timezone).startsWith(date + ' ');
  if (!onDay(now) || now < planningCutoff(day)) return undefined;
  const rounded = Math.ceil(now / 60_000) * 60_000;
  return new Date(onDay(rounded) ? rounded : now).toISOString();
}

// What Generate schedule will do, for a day that has no schedule.
function generateHint(day: Immutable<DayPlan>) {
  if (startOfFirstPlan(day) !== undefined) return 'Generate schedule plans the rest of today, starting now.';
  return day.date > clinicTimestamp(new Date().toISOString(), day.timezone).slice(0, 10)
    ? 'This day is planned automatically just after midnight. Generate it now if you need it sooner.'
    : 'Generate schedule plans the whole day.';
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
  const [adjusting, setAdjusting] = useState<{ trigger: HTMLElement; initial: string | undefined; attempted?: boolean } | null>(null);
  const [attempt, setAttempt] = useState<{ dayId: string; version: number; scheduleFrom: string | undefined }>();
  const [invalid, setInvalid] = useState(false);
  const [whatIf, setWhatIf] = useState<HTMLElement>();
  const write = useRecordWrite(refresh);
  if (!currentDay) return { notice: null, timing: null };
  const day = currentDay;
  // A day with no schedule is generated. A day with one is planned again from a chosen time.
  const draft = day.scheduleStatus === 'draft';
  const changing = busy || generating;
  const result = completed?.version === day.version ? completed.result : null;
  const saved = result && day.scheduleStatus === 'approved'
    && (result.status === 'optimal' || result.status === 'feasible') && result.unresolved.length === 0;

  async function generate(scheduleFrom?: string) {
    if (changing) return;
    setAttempt({ dayId: day.id, version: day.version, scheduleFrom });
    setCompleted(null);
    setGenerating(true);
    try {
      const start = scheduleFrom ?? startOfFirstPlan(day);
      const proposal = await saveSchedule(write.submit, day.id, day.version,
        start === undefined ? {} : { scheduleFrom: start }, () => schedule.isCurrent(day.id, day.version));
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
  // A conflict speaks only about the day it met and the refreshed one. Any later save moves the version past both.
  const conflict = write.error?.status === 409;
  const changedHere = conflict && attempt?.dayId === day.id
    && (day.version === attempt.version || day.version === write.error?.currentVersion);
  const manualFailure = attempt && (conflict ? changedHere && day.scheduleStatus === 'needs-review' : attempt.version === day.version)
    ? write.failure : '';
  const manualResult = result && !saved ? result : null;
  const autoResult = autoFailure?.result?.inputVersion === day.version ? autoFailure.result : undefined;
  const problems = manualResult ?? (manualFailure ? undefined : autoResult);
  const needsReview = Boolean(manualFailure || problems || autoFailure || day.scheduleStatus === 'needs-review');
  const adjustmentReview = Boolean(adjusting?.attempted && (manualFailure || manualResult));
  const stale = Boolean(manualFailure && conflict);
  const changedMessage = `This day changed. ${draft ? 'Generate' : 'Plan'} again using the refreshed settings.`;
  const changedNotice = changedHere && day.scheduleStatus !== 'needs-review' ? changedMessage : '';
  const message = stale ? changedMessage : manualFailure || (!manualResult && autoFailure?.message);

  function openAdjustment(trigger: HTMLElement, initial = suggestedResume(day)) {
    setInvalid(false);
    setAdjusting({ trigger, initial });
  }

  function closeAdjustment() {
    setAdjusting(null);
    if (conflict) setAttempt(undefined);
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

  const planAgain = !draft && <button type="button" className={stale || changedNotice ? 'primary' : undefined} disabled={changing}
    onClick={(event) => openAdjustment(event.currentTarget, manualReview ? attempt?.scheduleFrom : undefined)}>Plan again</button>;

  let reviewAction;
  if (manualReview) {
    if (onScheduleTab || manualFailure) {
      if (retryManual) {
        reviewAction = <button type="button" className="primary" disabled={changing} onClick={() => void generate(attempt?.scheduleFrom)}>Retry schedule update</button>;
      } else if (draft) {
        reviewAction = <button type="button" className={stale ? 'primary' : undefined} disabled={changing} onClick={() => void generate()}>Generate schedule</button>;
      }
    }
  } else if (retryAutomatic) {
    reviewAction = <button type="button" className="primary" disabled={changing} onClick={schedule.retry}>Retry schedule update</button>;
  } else if (!autoFailure?.administrationScoped || autoFailure.fullDayRetry) {
    reviewAction = <button type="button" className={problems ? undefined : 'primary'} disabled={changing}
      onClick={schedule.recalculateRemaining}>Recalculate all remaining doses</button>;
  }

  const scheduleWarnings = saved && !!result.warnings?.length && <ul className="issue-list" aria-label="Schedule warnings">
    {result.warnings.map(({ message, medicationIds }) => <li key={medicationIds.join(',') + message}>{message}</li>)}
  </ul>;
  const tryChange = (className?: string) => <button type="button" className={className} disabled={changing}
    onClick={(event) => setWhatIf(event.currentTarget)}>Try a change</button>;

  const notice = <>
    {needsReview ? <section className="day-notice schedule-review" aria-label="Schedule needs review" hidden={adjustmentReview}>
      <div className="schedule-bar">
        <div className="schedule-state">
          <h2>Schedule needs review</h2>
          {reviewDetails}
          {day.scheduleFrom && onScheduleTab && <p>Schedule from {plannedTime(day.scheduleFrom, day.date, day.timezone)}</p>}
          {day.needsRefresh && onScheduleTab && <p>Inherited settings have changed. Review them in the Settings tab.</p>}
        </div>
        {timing && <Link className="nav-link" to={timingHref}>View timing conflicts</Link>}
        {!archived && reviewAction}
      </div>
      {!archived && (onScheduleTab || (manualFailure && !draft)) && <div className="schedule-jobs mt-3">
        {onScheduleTab && tryChange()}
        {planAgain}
      </div>}
      {issues}
    </section> : onScheduleTab && <section className="day-notice schedule-review schedule-bar" data-status={day.scheduleStatus} aria-label="Schedule status">
      <div role="status" className="schedule-state">
        <strong>{day.scheduleStatus === 'approved' ? 'Schedule ready' : 'No schedule generated'}</strong>
        {draft && !archived && <p>{generateHint(day)}</p>}
        {changedNotice && !adjusting && <p>{changedNotice}</p>}
        {day.scheduleFrom && <p>Schedule from {plannedTime(day.scheduleFrom, day.date, day.timezone)}</p>}
        {day.needsRefresh && <p>Inherited settings have changed. Review them in the Settings tab.</p>}
        {saved && <p>{result.optimalityProven ? 'Proven optimal schedule' : 'Best schedule found. The slots satisfy the rules.'}</p>}
        {scheduleWarnings}
      </div>
      {!archived && <div className="actions schedule-jobs">
        {tryChange('ghost')}
        {planAgain}
        {draft && <button type="button" className="primary" disabled={changing} onClick={() => void generate()}>Generate schedule</button>}
      </div>}
    </section>}
    {!adjusting && progress}
    {adjusting && <DayDialog title="Plan again" trigger={adjusting.trigger} close={closeAdjustment} busy={generating}>
      <div className="record-summary schedule-recap">
        <strong>End of day remains {formatTime(day.medicationWindow.end)}.</strong>
        <p>{day.date} · {day.timezone}</p>
      </div>
      <p className="muted">Recorded outcomes stay as they are. The remaining doses, including delayed ones, are planned again from this time. To plan the whole day again, choose {formatTime(day.medicationWindow.start)}, when the medication window opens.</p>
      <form className="dialog-form" onSubmit={adjust}>
        <fieldset disabled={generating}>
          <ClinicTimeField label="Plan again from" timezone={day.timezone} date={day.date} initial={adjusting.initial} step={60} />
        </fieldset>
        {invalid && <p role="alert" className="error">Select an existing local time and its offset.</p>}
        {adjusting.attempted && <>
          {progress}
          {adjustmentReview && <section className="day-notice schedule-review" aria-label="Schedule needs review">
            <div className="schedule-state">
              <h3>Schedule needs review</h3>
              {reviewDetails}
            </div>
            {qualifyingResult && <ScheduleIssues day={day} conflicts={qualifyingResult.conflicts} review={issueReview} />}
          </section>}
        </>}
        {changedNotice && <p role="alert" className="error">{changedNotice}</p>}
        <button className={manualResult && adjustmentReview && manualResult.status !== 'search-limit' ? undefined : 'primary'} disabled={changing}>
          {adjustmentReview && retryManual ? 'Retry schedule update' : 'Plan again and save'}
        </button>
      </form>
    </DayDialog>}
    {whatIf && !archived && onScheduleTab && <WhatIfSchedule day={day} trigger={whatIf} initialResume={suggestedResume(day)}
      close={() => setWhatIf(undefined)} refresh={refresh} update={schedule.manualSaved} isCurrent={schedule.isCurrent} />}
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
    <div className="record-summary schedule-recap">
      <strong>{initial.dose.medication.rules.name} · Dose {initial.dose.ordinal}</strong>
      <p>{day.date} · {day.timezone}</p>
      {plannedAt && <p>Planned {plannedTime(plannedAt, day.date, day.timezone)}</p>}
    </div>
    <p className="muted">Choose a half-hour slot for this dose. {day.scheduleStatus === 'draft'
      ? 'The time will be used when you generate this day’s schedule.'
      : 'Saving a change updates the remaining schedule.'}</p>
    <form className="dialog-form" onSubmit={pin}>
      <ClinicTimeField label="Planned time" timezone={day.timezone} date={day.date} initial={initial.dose.pinnedAt ?? sameDaySlot} />
      {invalid && <p role="alert" className="error">Select an existing local time and its offset.</p>}
      {write.failure && <p role="alert" className="error">{write.error?.fields.find(({ field }) => field === 'pinnedAt')?.message ?? write.failure}</p>}
      {stale && <p role="alert" className="error">Close and reopen this dialog to review the current dose time before editing again.</p>}
      <div className="actions">
        <button className="primary" disabled={stale || write.busy}>Save time</button>
        {initial.dose.pinnedAt && <button type="button" disabled={stale || write.busy} onClick={() => void save(null)}>Use automatic scheduling</button>}
      </div>
    </form>
  </DayDialog>;
}
