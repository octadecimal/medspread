import type { Immutable } from '@hookstate/core';
import type { DayPlan, DoseObligation, ScheduleIssue, ScheduleResult } from '@medspread/contracts';
import type { ReviewTarget } from './schedule-review';

const resultLabels: Record<ScheduleResult['status'], string> = {
  optimal: 'Proven optimal schedule', feasible: 'Best schedule found', infeasible: 'Schedule needs review',
  'context-required': 'Schedule could not be generated', 'search-limit': 'Search limit reached',
};

export function doseOrdinals(ordinals: Set<number>) {
  const ranges: number[][] = [];
  for (const ordinal of [...ordinals].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last.at(-1)! + 1 === ordinal) last.push(ordinal);
    else ranges.push([ordinal]);
  }
  return ranges.map((range) => range.length === 1 ? String(range[0]) : `${range[0]}–${range.at(-1)}`).join(', ');
}

export function pinReviewDose(doses: readonly Immutable<DoseObligation>[]) {
  const outstanding = doses.filter(({ status }) => status === 'pending' || status === 'delayed');
  return outstanding.find(({ pinnedAt }) => pinnedAt) ?? outstanding[0];
}

export function ScheduleIssues({ day, conflicts, review }: {
  day: Immutable<DayPlan>; conflicts: ScheduleIssue[]; review?: ((target: ReviewTarget) => void) | undefined;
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
      if (issue.ruleId === 'meeting') affected.set('#meetings', 'Day events');
      else if (issue.ruleId === 'pinned-time') affected.set('#checklist', 'Dose checklist');
      else affected.set('#settings', 'Daily settings');
    }
    for (const [id, name] of affected) {
      const group = groups.get(id) ?? { name, ordinals: new Set<number>(), messages: new Set<string>(), actions: new Map<string, ReviewTarget>() };
      const groupDoses = affectedDoses.filter(({ medication }) => medication.medicationId === id);
      for (const { ordinal } of groupDoses) group.ordinals.add(ordinal);
      const related = [...affected].filter(([otherId]) => id !== otherId).map(([, otherName]) => otherName);
      group.messages.add(related.length ? `${issue.message} Also involves ${related.join(', ')}.` : issue.message);
      if (issue.ruleId === 'meeting') group.actions.set('Review day events', 'meetings');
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

export function ScheduleProblems({ day, result }: { day: Immutable<DayPlan>; result: ScheduleResult }) {
  const doses = new Map(day.obligations.map((dose) => [dose.id, dose]));
  const unresolved = result.unresolved.flatMap((id) => {
    const dose = doses.get(id);
    return dose ? [dose.medication.rules.name + ' · Dose ' + dose.ordinal] : [];
  });
  return <>
    <h2>{result.unresolved.length && (result.status === 'optimal' || result.status === 'feasible')
      ? 'Schedule is incomplete' : resultLabels[result.status]}</h2>
    {result.status === 'search-limit' && <p className="muted">The search ended before finding a complete schedule or proving that none exists.</p>}
    <ScheduleIssues day={day} conflicts={result.conflicts} />
    {unresolved.length > 0 && <p>Could not place all doses for {unresolved.join(', ')}.</p>}
    {!!result.warnings?.length && <ul className="issue-list" aria-label="Schedule warnings">
      {result.warnings.map(({ message, medicationIds }) => <li key={medicationIds.join(',') + message}>{message}</li>)}
    </ul>}
  </>;
}
