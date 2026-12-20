import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import type { AssignedMeeting, DayPlan, PatientMeetings, PatientRegimen, RegimenMedication } from '@medspread/contracts';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { apiRequest } from '../api';
import { LoadError } from '../catalog/resource';
import { plannedTime } from '../days/clinic-time';
import { useDay } from '../days/day-store';
import { statusLabels } from '../days/dose-checklist';
import { formatTime, formatWindow } from '../time';
import { patientUrl } from './patient-tabs';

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

function SavedDay({ day }: { day: Immutable<DayPlan> }) {
  const doses = new Map([
    ...day.scheduledCarryovers.map(({ obligation }) => [obligation.id, obligation] as const),
    ...day.obligations.map((obligation) => [obligation.id, obligation] as const),
  ]);
  const received = new Map(day.receivedAdministrations.map((event) => [event.obligationId, event]));
  const doseIds = new Set([...doses.keys(), ...received.keys()]);
  return <>
    {day.scheduleStatus === 'draft' && <p className="muted">Schedule not generated</p>}
    {day.scheduleStatus === 'needs-review' && <p className="patient-attention">Schedule needs updating</p>}
    {day.needsRefresh && <p className="patient-attention">Inherited settings have changed</p>}
    <div className="fields">
      <div>
        <h3 className="text-sm text-slate-700">Scheduled events</h3>
        {day.meetings.length ? <ul className="daily-list text-sm">
          {[...day.meetings].sort((a, b) => a.rules.startTime.localeCompare(b.rules.startTime)).map(({ id, rules }) => (
            <li key={id}>
              <p className="font-medium [overflow-wrap:anywhere]">{rules.name}</p>
              <p className="muted text-xs">{formatTime(rules.startTime)} · {rules.durationMinutes} min</p>
            </li>
          ))}
        </ul> : <p className="muted text-sm">No events</p>}
      </div>
      <div>
        <h3 className="text-sm text-slate-700">Medication outcomes</h3>
        {doseIds.size ? <ul className="daily-list text-sm">
          {[...doseIds].map((id) => {
            const dose = doses.get(id);
            const event = received.get(id);
            const { rules } = dose?.medication ?? event!.medication;
            const status = dose?.status ?? 'given';
            const plannedAt = dose?.currentPlannedAt ?? dose?.originalScheduledAt;
            const occurredAt = day.givenAtByObligation?.[id] ?? event?.occurredAt;
            const doseDetails = [rules.strengthForm, dose && `Dose ${dose.ordinal}`].filter(Boolean).join(' · ');
            return <li key={id}>
              <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="font-medium">{rules.name}</p>
                  {doseDetails && <p className="muted text-xs">{doseDetails}</p>}
                </div>
                <span className="status-tag text-xs font-semibold" data-status={status}>{statusLabels[status]}</span>
              </div>
              {(plannedAt || occurredAt) && <p className="muted mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                {plannedAt && <span>{dose?.currentPlannedAt ? 'Planned' : 'Originally planned'}{' '}
                  <time dateTime={plannedAt}>{plannedTime(plannedAt, day.date, day.timezone)}</time>
                </span>}
                {occurredAt && <span>Actual <time dateTime={occurredAt}>{plannedTime(occurredAt, day.date, day.timezone)}</time></span>}
              </p>}
            </li>;
          })}
        </ul> : <p className="muted text-sm">No doses</p>}
      </div>
    </div>
  </>;
}

function WeekDay({ date, path, patientId, current, previous, retry }: {
  date: string; path: string; patientId: string;
  current: EffectivePlan | null | undefined; previous: EffectivePlan | null | undefined; retry: () => void;
}) {
  const resource = useDay(path + '/days/' + date, true);
  const day = resource.data.get({ noproxy: true });
  const loading = resource.loading.get();
  const failure = resource.failure.get();
  const missing = resource.status.get() === 404;
  const plansFailed = current === null || previous === null || (current && previous && (
    current.regimen.version !== previous.regimen.version || current.groups.version !== previous.groups.version
    || current.regimen.version !== current.groups.version
  ));
  const changes = !plansFailed && current && previous ? [
    ...planChanges(previous.regimen.medications, current.regimen.medications, (entry) => entry.medicationId, 'medication', medicationDescription),
    ...planChanges(previous.groups.meetings, current.groups.meetings, (entry) => entry.meetingId, 'event', groupDescription),
  ] : [];
  const windowChange = day?.refreshReview?.changes.find((change) => change.kind === 'window');
  const title = Temporal.PlainDate.from(date).toLocaleString('en-US', { dateStyle: 'full' });
  const heading = 'patient-week-' + date;
  return <section className="card" aria-labelledby={heading}>
    <div className="page-heading mb-2 border-b border-slate-200 pb-2">
      <h2 className="text-base" id={heading}><time dateTime={date}>{title}</time></h2>
      <Link className="py-1 text-xs font-semibold text-blue-800 underline underline-offset-2" aria-label={'Open schedule for ' + title}
        to={patientUrl(patientId, 'Schedule', date)}>Open schedule</Link>
    </div>
    {loading ? <p className="muted text-sm" role="status">Loading schedule…</p> : missing ? <p className="muted text-sm">No schedule yet</p>
      : failure ? <LoadError message={'Schedule unavailable. ' + failure} retry={resource.retry} />
      : day && <SavedDay day={day} />}
    {plansFailed && <LoadError message="Planned changes unavailable." retry={retry} />}
    {(changes.length > 0 || windowChange) && <div className="mt-3 border-t border-slate-200 pt-2">
      <h3 className="text-sm text-slate-700">Planned changes</h3>
      <ul className="daily-list text-sm [overflow-wrap:anywhere]">
        {changes.map((change, index) => <li key={index}>{change}</li>)}
        {windowChange && <li>Medication window · {formatWindow(windowChange.before)} → {formatWindow(windowChange.after)}</li>}
      </ul>
    </div>}
  </section>;
}

export function PatientWeek({ patientId, start }: { patientId: string; start: string }) {
  const { baseline, dates, snapshots } = useMemo(() => {
    const first = Temporal.PlainDate.from(start);
    const dates = Array.from({ length: 7 }, (_, index) => first.add({ days: index }).toString());
    const baseline = start === '0001-01-01' ? null : first.subtract({ days: 1 }).toString();
    return { baseline, dates, snapshots: baseline ? [baseline, ...dates] : dates };
  }, [start]);
  const path = '/patients/' + encodeURIComponent(patientId);
  const { plans, retry } = useWeekPlans(path, snapshots);
  return <>
    {dates.map((date, index) => {
      const previous = dates[index - 1] ?? baseline;
      return <WeekDay key={date} date={date} path={path} patientId={patientId}
        current={plans[date]} previous={previous ? plans[previous] : undefined} retry={retry} />;
    })}
  </>;
}
