import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import type { AssignedMeeting, DayPlan, PatientMeetings, PatientRegimen, RegimenMedication } from '@medspread/contracts';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { apiRequest } from '../api';
import { LoadError } from '../catalog/resource';
import { clinicOccurrences, plannedTime } from '../days/clinic-time';
import { doseNode, type DayNode } from '../days/day-rail';
import { DaySpread } from '../days/day-spread';
import { useDay } from '../days/day-store';
import { useDisplayClock } from '../days/display-clock';
import { statusLabels } from '../days/dose-checklist';
import { formatTime, formatWindow } from '../time';
import { patientUrl } from './patient-tabs';
import './PatientWeek.css';

type EffectivePlan = { regimen: PatientRegimen; groups: PatientMeetings };

function useWeekPlans(path: string, dates: string[]) {
  const [attempt, setAttempt] = useState(0);
  const [plans, setPlans] = useState<Partial<Record<string, EffectivePlan | null>>>({});
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    for (const date of dates) {
      void Promise.all([
        apiRequest<PatientRegimen>(path + '/regimen/' + date, { signal }),
        apiRequest<PatientMeetings>(path + '/meetings/' + date, { signal }),
      ]).then(([regimen, groups]) => ({ regimen, groups }), () => null).then((plan) => {
        if (!signal.aborted) setPlans((current) => ({ ...current, [date]: plan }));
      });
    }
    return () => controller.abort();
  }, [path, dates, attempt]);

  return { plans, retry: () => { setPlans({}); setAttempt((current) => current + 1); } };
}

function planChanges<T>(before: T[], after: T[], id: (entry: T) => string, kind: string, describe: (entry: T) => string) {
  const previous = new Map(before.map((entry) => [id(entry), entry]));
  const next = new Map(after.map((entry) => [id(entry), entry]));
  return [
    ...before.filter((entry) => !next.has(id(entry))).map((entry) => `Remove ${kind} · ${describe(entry)}`),
    ...after.flatMap((entry) => {
      const old = previous.get(id(entry));
      if (!old) return [`Add ${kind} · ${describe(entry)}`];
      if (JSON.stringify(old) === JSON.stringify(entry)) return [];
      const prior = describe(old);
      const current = describe(entry);
      return [`Update ${kind} · ${prior === current ? current : `${prior} → ${current}`}`];
    }),
  ];
}

function medicationDescription({ rules }: RegimenMedication) {
  return [rules.name, rules.strengthForm, `${rules.requiredCount} required daily`, rules.fixedTimes.map(formatTime).join(', '), rules.doseInstructions]
    .filter(Boolean).join(' · ');
}

function groupDescription({ rules }: Pick<AssignedMeeting, 'rules'>) {
  return `${rules.name} · ${formatTime(rules.startTime)} · ${rules.durationMinutes} min`;
}

// The first plan after an empty day is one line of counts rather than an Add line for every item.
function firstPlan({ regimen, groups }: EffectivePlan) {
  const counts = ([[regimen.medications.length, 'medication'], [groups.meetings.length, 'event']] as const)
    .filter(([count]) => count)
    .map(([count, kind]) => `${count} ${kind}${count === 1 ? '' : 's'}`);
  return counts.length ? [`Add ${counts.join(' · ')}`] : [];
}

function dayOutcomes(day: Immutable<DayPlan>) {
  const doses = new Map([
    ...day.scheduledCarryovers.map(({ obligation }) => [obligation.id, obligation] as const),
    ...day.obligations.map((obligation) => [obligation.id, obligation] as const),
  ]);
  const received = new Map(day.receivedAdministrations.map((event) => [event.obligationId, event]));
  return [...new Set([...doses.keys(), ...received.keys()])].map((id) => {
    const dose = doses.get(id);
    const event = received.get(id);
    const occurredAt = day.givenAtByObligation?.[id] ?? event?.occurredAt;
    return {
      id, dose, rules: (dose?.medication ?? event!.medication).rules,
      status: dose?.status ?? 'given',
      plannedAt: dose?.currentPlannedAt ?? dose?.originalScheduledAt,
      occurredAt,
      slot: Date.parse((dose ? dose.currentPlannedAt : occurredAt) ?? ''),
    };
  });
}

// Compare local clock times on one reference date. The original instant still
// determines status, and the details retain the date and offset where needed.
const axisDate = '2000-01-01';
const axisWindow = { start: '00:00', end: '23:59:59.999' };
const axisEnd = Date.parse(axisDate + 'T' + axisWindow.end + 'Z');

type WeekOutcome = ReturnType<typeof dayOutcomes>[number] & { node: DayNode };

const exceptionLabels = [
  ['overdue', 'past planned time'], ['delayed', 'delayed'], ['missed', 'missed'], ['refused', 'refused'],
] as const;

function WeekSpread({ day, outcomes, now }: { day: Immutable<DayPlan>; outcomes: WeekOutcome[]; now: number }) {
  const { date, timezone } = day;
  const project = (instant: number) => {
    if (!Number.isFinite(instant)) return Infinity;
    const local = Temporal.Instant.fromEpochMilliseconds(instant).toZonedDateTimeISO(timezone);
    return local.toPlainDate().toString() === date
      ? Date.parse(axisDate + 'T' + local.toPlainTime().toString({ fractionalSecondDigits: 3 }) + 'Z') : Infinity;
  };
  const active = outcomes.filter(({ status }) => status !== 'cancelled');
  const counts = new Map<DayNode, number>();
  let offDate = 0;
  const doses = active.flatMap(({ id, slot, node }) => {
    counts.set(node, (counts.get(node) ?? 0) + 1);
    const when = project(slot);
    if (Number.isFinite(slot) && !Number.isFinite(when)) {
      offDate++;
      return [];
    }
    return [{ key: id, when, node }];
  });
  const events = day.meetings.flatMap(({ id, rules }) =>
    clinicOccurrences(date + 'T' + rules.startTime, timezone).slice(0, 1).map((start) => {
      const when = project(start.epochMilliseconds);
      return { key: id, when, duration: Math.min(rules.durationMinutes, (axisEnd - when) / 60000) };
    }));
  const projectedNow = project(now);
  return <>
    <DaySpread date={axisDate} timezone="UTC" window={axisWindow} doses={doses} events={events}
      now={Number.isFinite(projectedNow) ? projectedNow : undefined} />
    {active.length > 0 && <ul className="patient-week-summary" aria-label="Dose summary">
      <li>{counts.get('given') ?? 0} of {active.length} given</li>
      {exceptionLabels.map(([node, label]) => {
        const count = counts.get(node);
        return count ? <li key={node} data-node={node}>{count} {label}</li> : null;
      })}
      {offDate > 0 && <li>{offDate} {offDate === 1 ? 'dose' : 'doses'} timed on another date</li>}
    </ul>}
  </>;
}

function SavedDay({ day, outcomes }: { day: Immutable<DayPlan>; outcomes: WeekOutcome[] }) {
  return <>
    <div className="fields">
      <div>
        <h3>Scheduled events</h3>
        {day.meetings.length ? <ul className="daily-list text-sm">
          {[...day.meetings].sort((a, b) => a.rules.startTime.localeCompare(b.rules.startTime)).map(({ id, rules }) => (
            <li key={id}>
              <p className="font-medium [overflow-wrap:anywhere]">{rules.name}</p>
              <p className="muted text-xs">{formatTime(rules.startTime)} · {rules.durationMinutes} min
                {!clinicOccurrences(day.date + 'T' + rules.startTime, day.timezone).length && ' · Nonexistent local start'}
              </p>
            </li>
          ))}
        </ul> : <p className="muted text-sm">No events</p>}
      </div>
      <div>
        <h3>Medication outcomes</h3>
        {outcomes.length ? <ul className="daily-list text-sm">
          {outcomes.map(({ id, dose, rules, status, plannedAt, occurredAt, node }) => {
            const doseDetails = [rules.strengthForm, dose && `Dose ${dose.ordinal}`].filter(Boolean).join(' · ');
            const original = dose?.originalScheduledAt;
            return <li key={id}>
              <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="font-medium">{rules.name}</p>
                  {doseDetails && <p className="muted text-xs">{doseDetails}</p>}
                </div>
                {status === 'pending' ? <span className={node === 'overdue' ? 'rail-late text-xs' : 'sr-only'}>Not recorded yet</span>
                  : <span className="status-tag" data-status={status}>{statusLabels[status]}</span>}
              </div>
              {(plannedAt || occurredAt) && <p className="muted mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                {plannedAt && <span>{dose?.currentPlannedAt ? 'Planned' : 'Originally planned'}{' '}
                  <time dateTime={plannedAt}>{plannedTime(plannedAt, day.date, day.timezone)}</time>
                </span>}
                {original && original !== plannedAt && <span>Originally planned{' '}
                  <time dateTime={original}>{plannedTime(original, day.date, day.timezone)}</time>
                </span>}
                {occurredAt && <span>Actual <time dateTime={occurredAt}>{plannedTime(occurredAt, day.date, day.timezone)}</time></span>}
              </p>}
              {!plannedAt && !occurredAt && <p className="muted text-xs">Without a planned slot</p>}
            </li>;
          })}
        </ul> : <p className="muted text-sm">No doses</p>}
      </div>
    </div>
  </>;
}

function WeekDay({ date, path, patientId, current, previous, retry, expanded, toggle }: {
  date: string; path: string; patientId: string;
  current: EffectivePlan | null | undefined; previous: EffectivePlan | null | undefined; retry: () => void;
  expanded: boolean; toggle: () => void;
}) {
  const resource = useDay(path + '/days/' + date, true);
  const day = resource.data.get({ noproxy: true });
  const loading = resource.loading.get();
  const failure = resource.failure.get();
  const missing = resource.status.get() === 404;
  const saved = !loading && !failure ? day : null;
  const dayDoses = saved ? dayOutcomes(saved) : [];
  const now = useDisplayClock(saved?.timezone ?? 'UTC', date, dayDoses.map(({ slot }) => slot).filter(Number.isFinite));
  const outcomes = dayDoses.map((outcome) => ({ ...outcome, node: doseNode(outcome.status, outcome.slot, now) }));
  const plansFailed = current === null || previous === null || (current && previous && (
    current.regimen.version !== previous.regimen.version || current.groups.version !== previous.groups.version
    || current.regimen.version !== current.groups.version
  ));
  const changes = !plansFailed && current && previous
    ? !previous.regimen.medications.length && !previous.groups.meetings.length ? firstPlan(current) : [
      ...planChanges(previous.regimen.medications, current.regimen.medications, (entry) => entry.medicationId, 'medication', medicationDescription),
      ...planChanges(previous.groups.meetings, current.groups.meetings, (entry) => entry.meetingId, 'event', groupDescription),
    ] : [];
  const windowChange = day?.refreshReview?.changes.find((change) => change.kind === 'window');
  const localDate = Temporal.PlainDate.from(date);
  const title = localDate.toLocaleString('en-US', { dateStyle: 'full' });
  const heading = 'patient-week-' + date;
  const details = heading + '-details';
  return <section className="patient-week-day" aria-labelledby={heading} data-expanded={expanded}>
    <div className="patient-week-row">
      <h2 id={heading} aria-label={title}>
        <button type="button" aria-label={title} aria-expanded={expanded} aria-controls={details} onClick={toggle}>
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          <time dateTime={date}>{title}</time>
        </button>
      </h2>
      <div className="patient-week-plot">{saved && <WeekSpread day={saved} outcomes={outcomes} now={now} />}</div>
      <Link className="patient-week-link" aria-label={'Open schedule for ' + title}
        to={patientUrl(patientId, 'Schedule', date)}>Open schedule</Link>
    </div>
    <div className="patient-week-feedback">
      {loading ? <p className="muted" role="status">Loading schedule…</p> : missing ? <p className="muted">No schedule yet</p>
        : failure ? <LoadError message={'Schedule unavailable. ' + failure} retry={resource.retry} /> : day && <>
          {day.scheduleStatus === 'draft' && <p className="muted">Schedule not generated</p>}
          {day.scheduleStatus === 'needs-review' && <p className="patient-attention">Schedule needs updating</p>}
          {day.needsRefresh && <p className="patient-attention">Inherited settings have changed</p>}
        </>}
      {plansFailed && <LoadError message="Planned changes unavailable." retry={retry} />}
      {!expanded && (changes.length > 0 || windowChange) && <p className="muted">Planned changes</p>}
    </div>
    <div id={details} hidden={!expanded} className="patient-week-details">
      {expanded && saved && <SavedDay day={saved} outcomes={outcomes} />}
      {(changes.length > 0 || windowChange) && <div className="patient-week-changes">
        <h3>Planned changes</h3>
        <ul className="daily-list text-sm [overflow-wrap:anywhere]">
          {changes.map((change, index) => <li key={index}>{change}</li>)}
          {windowChange && <li>Medication window · {formatWindow(windowChange.before)} → {formatWindow(windowChange.after)}</li>}
        </ul>
      </div>}
    </div>
  </section>;
}

export function PatientWeek({ patientId, start }: { patientId: string; start: string }) {
  return <Week key={patientId + '/' + start} patientId={patientId} start={start} />;
}

function Week({ patientId, start }: { patientId: string; start: string }) {
  const [expanded, setExpanded] = useState<string | null>(start);
  const { baseline, dates, snapshots } = useMemo(() => {
    const first = Temporal.PlainDate.from(start);
    const dates = Array.from({ length: 7 }, (_, index) => first.add({ days: index }).toString());
    const baseline = start === '0001-01-01' ? null : first.subtract({ days: 1 }).toString();
    return { baseline, dates, snapshots: baseline ? [baseline, ...dates] : dates };
  }, [start]);
  const path = '/patients/' + encodeURIComponent(patientId);
  const { plans, retry } = useWeekPlans(path, snapshots);
  const dateLabel = (date: string) => Temporal.PlainDate.from(date).toLocaleString('en-US', { month: 'short', day: 'numeric' });
  return <div className="patient-week card">
    <header className="patient-week-header">
      <h2>{dateLabel(start)} – {dateLabel(dates[6]!)}</h2>
      <ul className="patient-week-legend" aria-label="Dose status legend">
        <li data-node="given">Given</li><li data-node="overdue">Past planned time</li>
        <li data-node="missed">Missed</li><li data-node="refused">Refused</li>
        <li data-node="delayed">Delayed</li><li data-node="pending">Upcoming</li><li data-node="event">Event</li>
      </ul>
    </header>
    <div className="patient-week-scale">
      <span>12 AM</span><span>6 AM</span><span>Noon</span><span>6 PM</span><span>12 AM</span>
    </div>
    {dates.map((date, index) => {
      const previous = dates[index - 1] ?? baseline;
      return <WeekDay key={date} date={date} path={path} patientId={patientId}
        current={plans[date]} previous={previous ? plans[previous] : undefined} retry={retry}
        expanded={expanded === date} toggle={() => setExpanded(expanded === date ? null : date)} />;
    })}
  </div>;
}
