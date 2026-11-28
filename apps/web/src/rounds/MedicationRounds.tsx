import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import type { ClinicSettings, DaySummaryObligation, Patient, PatientDaySummary } from '@medspread/contracts';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LoadError, useResource } from '../catalog/resource';
import { AdministrationDialog } from '../days/administration-dialog';
import { plannedTime, sameTimeZone } from '../days/clinic-time';
import { DayDialog } from '../days/day-dialog';
import { clinicDate, useDay } from '../days/day-store';
import { doseHeadingId, statusLabels } from '../days/dose-checklist';
import { ScheduleProblems } from '../days/schedule-problems';
import { useScheduleUpdates } from '../days/schedule-updates';
import { patientUrl } from '../patients/patient-tabs';

const linkClass = 'font-semibold text-blue-800 underline';

type RoundDose = { patient: Patient; dose: DaySummaryObligation; timezone: string };
type RoundSelection = Omit<RoundDose, 'timezone'> & { trigger: HTMLElement; attempt: number };

function outstanding(status: DaySummaryObligation['status']) {
  return status === 'pending' || status === 'delayed';
}

function roundRows(patients: readonly Patient[], summaries: Immutable<PatientDaySummary[]>, date: string, timezone: string) {
  const byPatient = new Map(summaries.map((row) => [row.patientId, row]));
  const issues: { patient: Patient; issue: string }[] = [];
  const times = new Map<string, { time: number; timezone: string; rows: RoundDose[] }>();
  const unscheduled: RoundDose[] = [];
  const timezones = [timezone];

  for (const patient of patients) {
    if (patient.archivedAt) continue;
    const summary = byPatient.get(patient.id);
    if (!summary || 'issue' in summary || summary.day.date !== date) {
      issues.push({
        patient, issue: summary && 'issue' in summary ? summary.issue : 'Schedule unavailable',
      });
      continue;
    }
    const savedTimezone = summary.day.timezone;
    const equivalent = timezones.find((known) => sameTimeZone(known, savedTimezone));
    const localZone = equivalent ?? savedTimezone;
    if (!equivalent) timezones.push(savedTimezone);
    const received = new Set(summary.day.receivedAdministrations.map(({ obligationId }) => obligationId));
    for (const obligation of summary.day.obligations) {
      const dose = received.has(obligation.id) && obligation.status !== 'cancelled'
        ? { ...obligation, status: 'given' as const } : obligation;
      const row = { patient, dose, timezone: localZone };
      if (dose.currentPlannedAt) {
        const time = Date.parse(dose.currentPlannedAt);
        const key = time + '-' + localZone;
        const group = times.get(key) ?? { time, timezone: localZone, rows: [] };
        group.rows.push(row);
        times.set(key, group);
      } else {
        unscheduled.push(row);
      }
    }
  }

  return { times: [...times].sort(([, left], [, right]) => left.time - right.time), issues, unscheduled };
}

function RoundOutcome({ selected, date, refreshRounds, setLocked }: {
  selected: RoundSelection; date: string; refreshRounds: () => void; setLocked: (locked: boolean) => void;
}) {
  const { patient, dose, trigger } = selected;
  const path = '/patients/' + encodeURIComponent(patient.id) + '/days/' + date;
  const owner = useDay(path, true);
  const day = owner.data.get({ noproxy: true });
  const schedule = useScheduleUpdates(day, path, owner.replace, owner.retry);
  const [open, setOpen] = useState(true);
  const previousBusy = useRef(false);
  const close = () => setOpen(false);
  const refresh = () => { owner.retry(); refreshRounds(); };

  useEffect(() => {
    if (previousBusy.current && !schedule.busy) refreshRounds();
    previousBusy.current = schedule.busy;
    setLocked(open || schedule.busy);
  }, [open, schedule.busy, refreshRounds, setLocked]);
  useEffect(() => () => setLocked(false), [setLocked]);

  const current = day?.obligations.find(({ id }) => id === dose.id);
  const failure = owner.failure.get();
  const recalculateAll = !schedule.failure || schedule.failure.fullDayRetry;
  return <>
    <div role="status" aria-label="Schedule updates" className="schedule-toast">
      {schedule.notice && <div>{schedule.notice.message}</div>}
    </div>
    {schedule.busy && <p role="status">Updating the remaining schedule…</p>}
    {!open && day && !schedule.busy && (day.scheduleStatus === 'needs-review' || schedule.failure) &&
      <section className="day-notice" aria-label="Schedule update">
        <p role="alert"><strong>{patient.name} · Schedule needs review.</strong></p>
        {schedule.failure?.message && <p>{schedule.failure.message}</p>}
        {schedule.failure?.result && <ScheduleProblems day={day} result={schedule.failure.result} />}
        <button type="button" onClick={recalculateAll ? schedule.recalculateRemaining : schedule.retry}>
          {recalculateAll ? 'Recalculate all remaining doses' : 'Retry schedule update'}
        </button>
      </section>}
    {open && (day && current
      ? <AdministrationDialog patientName={patient.name} selection={{ id: dose.id, ownerDayId: day.id, mode: 'record', trigger }}
          archived={false} close={close} refreshDay={refresh} updatingSchedule={schedule.busy} onSaved={schedule.administrationSaved} />
      : <DayDialog title="Record outcome" trigger={trigger} close={close}>
          {owner.loading.get() ? <p role="status">Loading patient schedule…</p>
            : failure ? <LoadError message={failure} retry={owner.retry} />
              : <p role="alert">This dose is no longer on the patient schedule. Refresh rounds to see changes.</p>}
        </DayDialog>)}
  </>;
}

function RoundsForDate({ date, timezone, locked, setLocked }: {
  date: string; timezone: string; locked: boolean; setLocked: (locked: boolean) => void;
}) {
  const roster = useResource<Patient[]>('/patients', []);
  const summaries = useResource<PatientDaySummary[]>('/patient-day-summaries?date=' + date, []);
  const [selected, setSelected] = useState<RoundSelection>();
  const loading = roster.loading.get() || summaries.loading.get();
  const failure = roster.failure.get() || summaries.failure.get();
  const { times, issues, unscheduled } = roundRows(
    roster.data.get({ noproxy: true }), summaries.data.get({ noproxy: true }), date, timezone,
  );

  function refresh() {
    roster.retry();
    summaries.retry();
  }

  function renderDoses(rows: RoundDose[]) {
    return <ul className="daily-list text-sm">
      {rows.map(({ patient, dose, timezone: localZone }) => {
        const { name, strengthForm } = dose.medication.rules;
        const savedZone = !dose.currentPlannedAt && localZone !== timezone ? localZone : '';
        return <li key={dose.id}>
          <div className="dose-heading">
            <Link className={linkClass + ' min-w-0 wrap-anywhere'} to={patientUrl(patient.id, 'Schedule', date) + '#' + encodeURIComponent(doseHeadingId(dose.id))}>
              {patient.name}
            </Link>
            <span className="status-tag shrink-0 text-xs font-semibold" data-status={dose.status}>{statusLabels[dose.status]}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="min-w-0 grow basis-48 wrap-anywhere">{[name, strengthForm, 'Dose ' + dose.ordinal, savedZone].filter(Boolean).join(' · ')}</p>
            {outstanding(dose.status) && <button type="button" className="min-h-9 px-2 py-1 text-xs"
              aria-label={['Record outcome for ' + patient.name, name, 'Dose ' + dose.ordinal].join(' · ')}
              disabled={locked || loading} onClick={(event) => {
                setLocked(true);
                setSelected({ patient, dose, trigger: event.currentTarget, attempt: (selected?.attempt ?? 0) + 1 });
              }}>Record outcome</button>}
          </div>
        </li>;
      })}
    </ul>;
  }

  return <>
    <div className="page-heading">
      <p className="muted text-xs">Clinic time · {timezone}</p>
      <button type="button" disabled={locked || loading} onClick={refresh}>Refresh rounds</button>
    </div>
    {selected && <RoundOutcome key={selected.attempt} selected={selected} date={date}
      refreshRounds={summaries.retry} setLocked={setLocked} />}
    {loading && <p role="status">Loading medication rounds…</p>}
    {failure ? <p className="error" role="alert">Medication rounds could not be loaded. {failure} Use Refresh rounds to retry.</p> : <>
      {times.map(([key, { time, timezone: displayZone, rows }]) => {
        const instant = new Date(time).toISOString();
        const heading = 'round-' + key;
        return <section key={key} className="card" aria-labelledby={heading}>
          <h2 id={heading} className="border-b border-slate-200 pb-2 font-bold wrap-anywhere"><time dateTime={instant}>{plannedTime(instant, date, displayZone)}</time>
            {displayZone !== timezone && <> · <span className="muted text-xs font-medium">{displayZone}</span></>}
          </h2>
          {renderDoses(rows)}
        </section>;
      })}
      {!loading && !times.length && <p className="muted">No planned times on the available schedules.</p>}
      {!!unscheduled.length && <section className="card" aria-labelledby="unscheduled-doses">
        <h2 id="unscheduled-doses" className="border-b border-slate-200 pb-2">Unscheduled doses</h2>
        {renderDoses(unscheduled)}
      </section>}
      {!loading && !!issues.length && <section className="card" aria-labelledby="rounds-schedule-issues">
        <h2 id="rounds-schedule-issues">Schedules missing or unavailable</h2>
        <ul className="daily-list">
          {issues.map(({ patient, issue }) => <li key={patient.id}>
            <Link className={linkClass} to={patientUrl(patient.id, 'Schedule', date)}>{patient.name}</Link>
            <p className="patient-attention">{issue}</p>
          </li>)}
        </ul>
      </section>}
    </>}
  </>;
}

export function MedicationRounds() {
  const [params, setParams] = useSearchParams();
  const settings = useResource<ClinicSettings | null>('/clinic-settings', null);
  const timezone = settings.data.get({ noproxy: true })?.timezone;
  const date = params.get('date') ?? (timezone ? clinicDate(timezone, new Date()) : '');
  const [locked, setLocked] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  let valid = false;
  try {
    valid = Temporal.PlainDate.from(date).toString() === date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000');
  } catch {
    // The selected date did not parse.
  }
  return <>
    <div className="page-heading">
      <h1 id="dose-checklist-heading" ref={heading} tabIndex={-1}>Medication rounds</h1>
      <Link className="nav-link" to="/">Back to Today</Link>
    </div>
    {timezone && <label className="mb-3 w-fit">Clinic date
      <input type="date" min="0001-01-01" max="9999-12-31" value={valid ? date : ''} disabled={locked}
        onChange={({ target }) => {
          if (target.value && target.validity.valid) setParams({ date: target.value });
        }} />
    </label>}
    {settings.loading.get() ? <p role="status">Loading clinic settings…</p>
      : !timezone ? <LoadError message={'Clinic settings could not be loaded. ' + settings.failure.get()} retry={settings.retry} />
        : valid ? <RoundsForDate key={date} date={date} timezone={timezone} locked={locked} setLocked={setLocked} />
          : <p role="alert" className="error">Choose a valid clinic date.</p>}
  </>;
}
