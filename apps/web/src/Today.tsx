import { Temporal } from '@js-temporal/polyfill';
import type { DaySummary, Patient, PatientDaySummary } from '@medspread/contracts';
import { useContext, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { apiRequest } from './api';
import { errorMessage } from './catalog/resource';
import { ClinicSession } from './clinic-resource';
import { plannedTime, sameTimeZone } from './days/clinic-time';
import { dayReadDeadlineMs, useDayRefresh } from './days/day-refresh';
import { clinicDate } from './days/day-store';
import { doseHeadingId } from './days/dose-checklist';
import { summarizeDoses } from './days/dose-summary';
import { patientUrl } from './patients/patient-tabs';

type PatientDay = { patient: Patient } & ({ day: DaySummary } | { issue: 'No schedule yet' | 'Schedule unavailable' });

interface TodaySnapshot {
  request: Date;
  timezone?: string;
  patientCount?: number;
  days?: PatientDay[];
  error?: string;
  now: Date;
}

async function readPatientDays(patients: Patient[], date: string, signal: AbortSignal): Promise<PatientDay[]> {
  const summaries = await apiRequest<PatientDaySummary[]>('/patient-day-summaries?date=' + date, { signal }, dayReadDeadlineMs)
    .catch(() => []);
  const byPatient = new Map(summaries.map((summary) => [summary.patientId, summary]));
  return patients.map((patient) => {
    const summary = byPatient.get(patient.id);
    if (summary && 'day' in summary && summary.day.date === date) return { patient, day: summary.day };
    return { patient, issue: summary && 'issue' in summary ? summary.issue : 'Schedule unavailable' };
  });
}

function useToday() {
  const { read } = useContext(ClinicSession);
  const [request, setRequest] = useState(() => new Date());
  const [snapshot, setSnapshot] = useState<TodaySnapshot>();
  const timezone = snapshot?.timezone;
  const pending = snapshot?.request !== request || (!snapshot.days && !snapshot.error);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const [patients, clinic] = await Promise.all([
          apiRequest<Patient[]>('/patients', { signal }, dayReadDeadlineMs),
          read(signal, dayReadDeadlineMs),
        ]);
        if (signal.aborted) return;
        const active = patients.filter((patient) => !patient.archivedAt);
        const now = new Date();
        const header = { request, timezone: clinic.timezone, patientCount: active.length, now };
        if (!active.length) {
          setSnapshot({ ...header, days: [] });
          return;
        }
        const date = clinicDate(clinic.timezone, now);
        setSnapshot((current) => current?.error || (current?.days && current.timezone === clinic.timezone
          && clinicDate(clinic.timezone, current.now) === date) ? current : header);
        const days = await readPatientDays(active, date, signal);
        if (signal.aborted) return;
        const completedAt = new Date();
        if (clinicDate(clinic.timezone, completedAt) !== date) {
          setRequest((current) => current === request ? completedAt : current);
        } else {
          setSnapshot({ ...header, now: completedAt, days });
        }
      } catch (error) {
        if (!signal.aborted) setSnapshot({ request, now: new Date(), error: errorMessage(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [read, request]);

  useDayRefresh(timezone, request, pending, setRequest);

  const currentDate = snapshot?.request === request || !snapshot?.timezone
    || clinicDate(snapshot.timezone, snapshot.now) === clinicDate(snapshot.timezone, request);
  return {
    snapshot: currentDate ? snapshot : undefined,
    pending,
    refresh: () => setRequest(new Date()),
  };
}

const upcomingLimit = 10;

interface ReviewDose {
  id: string;
  at: string;
  when: number;
  name: string;
  strengthForm: string;
  ordinal: number;
  checklistDose: boolean;
}

function reviewDays(days: PatientDay[], date: string, timezone: string, now: Date) {
  const clinicDay = Temporal.PlainDate.from(date);
  const start = clinicDay.toZonedDateTime(timezone).epochMilliseconds;
  const end = clinicDay.add({ days: 1 }).toZonedDateTime(timezone).epochMilliseconds;
  const nowMs = now.getTime();
  const upcoming: (ReviewDose & { patient: Patient })[] = [];
  let incomplete = false;
  const attention = days.flatMap((row) => {
    const { patient } = row;
    if ('issue' in row) {
      if (row.issue === 'Schedule unavailable') incomplete = true;
      return [{ patient, issues: [row.issue], past: [] }];
    }
    const { day } = row;
    const { doses, attention: issues } = summarizeDoses(day);
    if (!sameTimeZone(day.timezone, timezone)) {
      issues.push('Schedule timezone differs from clinic settings — review schedule');
      return [{ patient, issues, past: [] }];
    }
    const checklistIds = new Set(day.obligations.map(({ id }) => id));
    const past: (ReviewDose & { time: string })[] = [];
    for (const { status, obligation } of doses) {
      const at = obligation?.currentPlannedAt;
      if (!at || (status !== 'pending' && status !== 'delayed')) continue;
      const when = Date.parse(at);
      if (!(when >= start && when < end)) continue;
      const overdue = when < nowMs;
      if (overdue ? status !== 'pending' : day.scheduleStatus !== 'approved' || day.needsRefresh) continue;
      const { name, strengthForm } = obligation.medication.rules;
      const { id, ordinal } = obligation;
      const dose = { id, at, when, name, strengthForm, ordinal, checklistDose: checklistIds.has(id) };
      if (overdue) past.push({ ...dose, time: plannedTime(at, date, timezone) });
      else upcoming.push({ ...dose, patient });
    }
    past.sort((a, b) => a.when - b.when);
    return issues.length || past.length ? [{ patient, issues, past }] : [];
  });
  upcoming.sort((a, b) => a.when - b.when);
  return {
    attention, incomplete, upcomingCount: upcoming.length,
    upcoming: upcoming.slice(0, upcomingLimit).map((dose) => ({ ...dose, time: plannedTime(dose.at, date, timezone) })),
  };
}

export function Today() {
  const { snapshot, pending, refresh } = useToday();
  const { timezone, patientCount, days, now, error } = snapshot ?? {};
  const date = timezone && now ? clinicDate(timezone, now) : '';
  const review = useMemo(() => days && timezone && now && patientCount ? reviewDays(days, date, timezone, now) : null,
    [days, date, timezone, now, patientCount]);
  const complete = !pending && review && !review.incomplete;
  const scheduleLink = (patient: Patient, doseId?: string, label?: string, text = patient.name) => (
    <Link className="font-semibold text-blue-800 underline wrap-anywhere" aria-label={label}
      to={patientUrl(patient.id, 'Schedule', date) + (doseId ? '#' + encodeURIComponent(doseHeadingId(doseId)) : '')}>{text}</Link>
  );

  return <>
    <div className="page-heading staff-today-heading">
      <div>
        <h1>Today</h1>
        {date && <p className="muted">
          <time dateTime={date}>{new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: timezone }).format(now)}</time>
        </p>}
      </div>
      <div className="actions staff-today-actions">
        <button className="staff-today-refresh" type="button" disabled={pending} onClick={refresh}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 10a8 8 0 1 0 0 6M20 4v6h-6" /></svg>Refresh
        </button>
        {date && <Link className="nav-link staff-today-rounds" to={'/staff/rounds?date=' + date}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2h6v2M9 10l2 2 4-4M9 16h6" /></svg>
          Medication rounds
          <svg className="staff-today-chevron" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6" /></svg>
        </Link>}
        <Link className="nav-link" to={'/staff/groups' + (date ? '?date=' + date : '')}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="9" cy="7" r="3" /><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 4v3" /></svg>Groups
        </Link>
        <Link className="nav-link" to="/staff/handoff">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4" /></svg>Shift handoff
        </Link>
      </div>
    </div>
    {patientCount ? <p className="muted mb-3">{patientCount} active {patientCount === 1 ? 'patient' : 'patients'}</p> : null}
    {pending && <p className="card muted" role="status">
      {days || error ? 'Refreshing today’s schedules…' : 'Loading today’s schedules…'}
    </p>}
    {error && <p className="error" role="alert">Today’s schedules could not be loaded. {error} Use Refresh to retry.</p>}
    {review?.incomplete && <p className="error" role="alert">Today’s schedules are incomplete. Use Refresh to retry.</p>}
    {patientCount === 0 && <p className="card muted">No active patients. <Link className="text-blue-800 underline" to="/patients">Patients</Link></p>}
    <section className="card" aria-labelledby="today-attention">
      <h2 id="today-attention">Needs attention</h2>
      <ul className="daily-list">
        {review?.attention.map(({ patient, issues, past }) => <li key={patient.id}>
          {scheduleLink(patient)}
          {issues.length > 0 && <p className="patient-attention">{issues.join(' · ')}</p>}
          {past.length > 0 && <details>
            <summary className="patient-attention cursor-pointer">Past planned time — no outcome recorded ({past.length})</summary>
            <ul className="ml-4 mt-1">
              {past.map(({ id, at, name, ordinal, time, checklistDose }) => {
                const title = name + ' · Dose ' + ordinal;
                return <li key={id} className="timeline-dose-row">
                  {scheduleLink(patient, checklistDose ? id : undefined, patient.name + ' · ' + title + ' · ' + time, title)}
                  <time dateTime={at}>{time}</time>
                </li>;
              })}
            </ul>
          </details>}
        </li>)}
      </ul>
      {complete && !review.attention.length && <p className="muted">Nothing needs attention.</p>}
    </section>
    <section className="card" aria-labelledby="today-upcoming">
      <h2 id="today-upcoming">Coming up</h2>
      <ol className="daily-list">
        {review?.upcoming.map(({ id, patient, name, strengthForm, at, time, ordinal, checklistDose }) =>
          <li key={patient.id + '/' + id}>
            <div className="timeline-dose-row">
              <time className="font-semibold" dateTime={at}>{time}</time>
              {checklistDose ? scheduleLink(patient, id, [patient.name, name, 'Dose ' + ordinal, time].join(' · ')) : scheduleLink(patient)}
              <span className="timeline-medication">{name}{strengthForm && ' · ' + strengthForm}</span>
            </div>
          </li>)}
      </ol>
      {complete && !review.upcoming.length && <p className="muted">No upcoming doses.</p>}
      {review && review.upcomingCount > upcomingLimit && <p className="muted mt-2">
        Showing {upcomingLimit} of {review.upcomingCount} upcoming doses.
      </p>}
    </section>
  </>;
}
