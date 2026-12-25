import { useClinicSettings } from '../clinic-resource';
import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import type { DaySummaryObligation, Patient, PatientDaySummary } from '@medspread/contracts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router';
import { LoadError, useResource } from '../catalog/resource';
import { plannedTime, sameTimeZone } from '../days/clinic-time';
import { clinicDate } from '../days/day-store';
import { useDisplayClock } from '../days/display-clock';
import { doseHeadingId, statusLabels } from '../days/dose-checklist';
import { RecordOutcome, type OutcomeSelection } from '../days/record-outcome';
import { patientUrl } from '../patients/patient-tabs';
import './MedicationRounds.css';

type RoundDose = { patient: Patient; dose: DaySummaryObligation; timezone: string };

function outstanding(status: DaySummaryObligation['status']) {
  return status === 'pending' || status === 'delayed';
}

function doseKey({ patient, dose }: RoundDose) {
  return patient.id + '/' + dose.id;
}

function doseCount(count: number) {
  return count + (count === 1 ? ' dose' : ' doses');
}

function roundTiming(time: number, now: number, today: boolean) {
  if (!today) return time < now ? 'Past planned time' : '';
  const minutes = time < now ? Math.floor((now - time) / 60_000) : Math.ceil((time - now) / 60_000);
  const duration = [minutes >= 60 && Math.floor(minutes / 60) + ' h', minutes % 60 && (minutes % 60) + ' min']
    .filter(Boolean).join(' ');
  if (time < now) return duration ? 'Past planned time · ' + duration : 'Past planned time';
  return duration ? 'In ' + duration : 'Due now';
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

function RoundsForDate({ date, timezone, tools, locked, setLocked }: {
  date: string; timezone: string; tools: HTMLElement | null; locked: boolean; setLocked: (locked: boolean) => void;
}) {
  const roster = useResource<Patient[]>('/patients', []);
  const summaries = useResource<PatientDaySummary[]>('/patient-day-summaries?date=' + date, []);
  const [selected, setSelected] = useState<OutcomeSelection & { heading: string }>();
  // The dose whose dialog is open. Its button stays enabled so that cancelling can return focus to it.
  const [dialogDose, setDialogDose] = useState('');
  const savedUnder = useRef('');
  useEffect(() => { if (!locked) setDialogDose(''); }, [locked]);
  // What had an outcome when the page opened. Only that folds away, so nothing moves while staff work.
  const [opened, setOpened] = useState<{ rounds: Set<string>; doses: Set<string> }>();
  const loading = roster.loading.get() || summaries.loading.get();
  const failure = roster.failure.get() || summaries.failure.get();
  const { times, issues, unscheduled } = roundRows(
    roster.data.get({ noproxy: true }), summaries.data.get({ noproxy: true }), date, timezone,
  );
  const now = useDisplayClock(timezone, date, times.map(([, { time }]) => time).filter(Number.isFinite));
  const today = date === clinicDate(timezone, new Date(now));
  if (!opened && !loading && !failure) {
    setOpened({
      rounds: new Set(times.filter(([, { rows }]) => rows.every(({ dose }) => !outstanding(dose.status))).map(([key]) => key)),
      doses: new Set(times.flatMap(([, { rows }]) => rows).filter(({ dose }) => !outstanding(dose.status)).map(doseKey)),
    });
  }
  // A round or dose that gets work again stays unfolded after it is recorded.
  if (opened) {
    const rounds = times.filter(([key, { rows }]) => opened.rounds.has(key) && rows.some(({ dose }) => outstanding(dose.status)));
    const doses = times.flatMap(([, { rows }]) => rows).filter((row) => outstanding(row.dose.status) && opened.doses.has(doseKey(row)));
    if (rounds.length || doses.length) {
      const next = { rounds: new Set(opened.rounds), doses: new Set(opened.doses) };
      for (const [key] of rounds) next.rounds.delete(key);
      for (const row of doses) next.doses.delete(doseKey(row));
      setOpened(next);
    }
  }
  const finished = times.filter(([key, { rows }]) => opened?.rounds.has(key) && rows.every(({ dose }) => !outstanding(dose.status)));
  const current = times.filter((round) => !finished.includes(round));
  const allRecorded = finished.length > 0 && !current.length && !issues.length
    && !unscheduled.some(({ dose }) => outstanding(dose.status));

  // A save can take the recorded dose's whole section away, and focus with it.
  useLayoutEffect(() => {
    if (!savedUnder.current) return;
    const section = document.getElementById(savedUnder.current);
    if (section && !section.closest('details:not([open])')) return;
    savedUnder.current = '';
    if (document.activeElement === document.body || document.activeElement === section) {
      document.getElementById('dose-checklist-heading')?.focus({ preventScroll: true });
    }
  });

  function refresh() {
    roster.retry();
    summaries.retry();
  }

  function renderDoses(rows: RoundDose[], heading: string, late = false) {
    return <ul className="rounds-list">
      {rows.map(({ patient, dose, timezone: localZone }) => {
        const { name, strengthForm } = dose.medication.rules;
        const savedZone = !dose.currentPlannedAt && localZone !== timezone ? localZone : '';
        const pending = dose.status === 'pending';
        const statusId = 'round-status-' + dose.id;
        return <li key={dose.id} className="rounds-dose">
          <div className="rounds-dose-details">
            <div className="rounds-person">
              <span className="rounds-avatar" aria-hidden="true">{patient.name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('').toUpperCase()}</span>
              <Link to={patientUrl(patient.id, 'Schedule', date) + '#' + encodeURIComponent(doseHeadingId(dose.id))}>
                {patient.name}
              </Link>
            </div>
            <p className="muted">{[name, strengthForm, 'Dose ' + dose.ordinal, savedZone].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="rounds-dose-action">
            {pending ? <span id={statusId} className="sr-only">No outcome recorded</span>
              : <span id={statusId} className="status-tag" data-status={dose.status}>{statusLabels[dose.status]}</span>}
            {outstanding(dose.status) && <button type="button" className={late ? 'primary' : undefined}
              aria-label={['Record outcome for ' + patient.name, name, 'Dose ' + dose.ordinal].join(' · ')}
              aria-describedby={statusId + ' ' + heading}
              disabled={loading || (locked && dialogDose !== dose.id)} onClick={(event) => {
                setLocked(true);
                setDialogDose(dose.id);
                setSelected({ patient, doseId: dose.id, heading, trigger: event.currentTarget, attempt: (selected?.attempt ?? 0) + 1 });
              }}>Record outcome</button>}
          </div>
        </li>;
      })}
    </ul>;
  }

  function renderRound([key, { time, timezone: displayZone, rows }]: (typeof times)[number], isFinished: boolean) {
    const instant = new Date(time).toISOString();
    const heading = 'round-' + key;
    const left = rows.filter(({ dose }) => outstanding(dose.status)).length;
    const late = left > 0 && time < now;
    const total = rows.filter(({ dose }) => dose.status !== 'cancelled').length;
    const timing = left ? roundTiming(time, now, today) : '';
    const done = isFinished ? [] : rows.filter((row) => !outstanding(row.dose.status) && opened?.doses.has(doseKey(row)));
    const shown = rows.filter((row) => !done.includes(row));
    return <section key={key} aria-labelledby={heading}>
      <div className="rounds-time">
        <h2 id={heading} tabIndex={-1}><time dateTime={instant}>{plannedTime(instant, date, displayZone)}</time>
          {displayZone !== timezone && <> · <span className="muted">{displayZone}</span></>}
        </h2>
        {total > 0 && <span className="muted">{isFinished ? doseCount(total) : left + ' of ' + total + ' left'}</span>}
        {timing && <span className={late ? 'status-tag' : 'muted'} data-status={late ? 'delayed' : undefined}>
          {timing}
        </span>}
      </div>
      <div className="card rounds-card" data-late={late}>
        {shown.length > 0 && renderDoses(shown, heading, late)}
        {done.length > 0 && <details className="rounds-done">
          <summary>{done.length} finished {done.length === 1 ? 'dose' : 'doses'}</summary>
          {renderDoses(done, heading)}
        </details>}
      </div>
    </section>;
  }

  function finishedRange() {
    const ends = [finished[0]!, finished.at(-1)!].map(([, { time, timezone: displayZone }]) =>
      plannedTime(new Date(time).toISOString(), date, displayZone));
    return [...new Set(ends)].join(' to ');
  }

  return <>
    {tools && createPortal(<button type="button" disabled={locked || loading} onClick={refresh}>Refresh rounds</button>, tools)}
    <p className="muted text-xs rounds-zone">Clinic time · {timezone}</p>
    {selected && <RecordOutcome key={selected.attempt} selected={selected} date={date}
      refresh={summaries.retry} setLocked={setLocked} returnFocusId={selected.heading} keepScroll
      afterSave={() => { savedUnder.current = selected.heading; setDialogDose(''); }}
      refreshHint="Refresh rounds to see changes." />}
    {loading && <p role="status" className={opened ? 'sr-only' : undefined}>Loading medication rounds…</p>}
    {failure ? <p className="error" role="alert">Medication rounds could not be loaded. {failure} Use Refresh rounds to retry.</p>
      : opened && <>
        {allRecorded && <p className="card rounds-all" role="status">Every planned dose on this date has an outcome.</p>}
        {finished.length > 0 && <details className="card rounds-finished">
          <summary><b>Finished rounds</b> · {finished.length}<span className="sr-only">, </span><span>{finishedRange()}</span></summary>
          {finished.map((round) => renderRound(round, true))}
        </details>}
        {current.map((round) => renderRound(round, false))}
        {!times.length && <p className="muted">No planned times on the available schedules.</p>}
        {!!unscheduled.length && <section aria-labelledby="unscheduled-doses">
          <div className="rounds-time"><h2 id="unscheduled-doses" tabIndex={-1}>Unscheduled doses</h2></div>
          <div className="card rounds-card">{renderDoses(unscheduled, 'unscheduled-doses')}</div>
        </section>}
        {!!issues.length && <section className="card" aria-labelledby="rounds-schedule-issues">
          <h2 id="rounds-schedule-issues">Schedules missing or unavailable</h2>
          <ul className="rounds-list">
            {issues.map(({ patient, issue }) => <li key={patient.id}>
              <Link to={patientUrl(patient.id, 'Schedule', date)}>{patient.name}</Link>
              <p className="patient-attention">{issue}</p>
            </li>)}
          </ul>
        </section>}
      </>}
  </>;
}

export function MedicationRounds() {
  const [params, setParams] = useSearchParams();
  const settings = useClinicSettings();
  const timezone = settings.data.get({ noproxy: true })?.timezone;
  // Without a date in the address, keep the one the page opened with past midnight.
  const [openedDate, setOpenedDate] = useState('');
  if (!openedDate && timezone) setOpenedDate(clinicDate(timezone, new Date()));
  const date = params.get('date') ?? openedDate;
  const [locked, setLocked] = useState(false);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  let valid = false;
  try {
    valid = Temporal.PlainDate.from(date).toString() === date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000');
  } catch {
    // The selected date did not parse.
  }
  return <div className="rounds-page">
    <div className="page-heading">
      <h1 id="dose-checklist-heading" ref={heading} tabIndex={-1}>Medication rounds</h1>
      <Link className="nav-link" to="/">Back to Today</Link>
    </div>
    {timezone && <div className="rounds-tools" ref={setTools}>
      <label className="w-fit">Clinic date
        <input type="date" min="0001-01-01" max="9999-12-31" value={valid ? date : ''} disabled={locked}
          onChange={({ target }) => {
            if (target.value && target.validity.valid) setParams({ date: target.value });
          }} />
      </label>
    </div>}
    {settings.loading.get() ? <p role="status">Loading clinic settings…</p>
      : !timezone ? <LoadError message={'Clinic settings could not be loaded. ' + settings.failure.get()} retry={settings.retry} />
        : valid ? <RoundsForDate key={date} date={date} timezone={timezone} tools={tools} locked={locked} setLocked={setLocked} />
          : <p role="alert" className="error">Choose a valid clinic date.</p>}
  </div>;
}
