import { Temporal } from '@js-temporal/polyfill';
import type { ClinicSettings, DayPlan, Patient } from '@medspread/contracts';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, apiRequest } from './api';
import { errorMessage } from './catalog/resource';
import { plannedTime } from './days/clinic-time';
import { clinicDate } from './days/day-store';
import { doseHeadingId } from './days/dose-checklist';
import { summarizeDoses } from './days/dose-summary';
import { patientUrl } from './patients/patient-tabs';

type PatientDay = { patient: Patient } & ({ day: DayPlan } | { issue: 'No schedule yet' | 'Schedule unavailable' });

interface TodaySnapshot {
  request: Date;
  timezone?: string;
  patientCount?: number;
  days?: PatientDay[];
  error?: string;
  now: Date;
}

async function readPatientDay(patient: Patient, date: string, signal: AbortSignal): Promise<PatientDay> {
  try {
    const day = await apiRequest<DayPlan>('/patients/' + encodeURIComponent(patient.id) + '/days/' + date, { signal });
    return day?.date === date ? { patient, day } : { patient, issue: 'Schedule unavailable' };
  } catch (error) {
    return { patient, issue: error instanceof ApiError && error.status === 404 ? 'No schedule yet' : 'Schedule unavailable' };
  }
}

function useToday() {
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
          apiRequest<Patient[]>('/patients', { signal }),
          apiRequest<ClinicSettings>('/clinic-settings', { signal }),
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
        const days = await Promise.all(active.map((patient) => readPatientDay(patient, date, signal)));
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
  }, [request]);

  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === 'hidden') return;
      const now = new Date();
      const changedDate = timezone && clinicDate(timezone, now) !== clinicDate(timezone, request);
      if (!pending || changedDate) setRequest((current) => current === request ? now : current);
    };
    const interval = window.setInterval(refreshVisible, 60_000);
    const midnight = timezone && Temporal.Now.instant().toZonedDateTimeISO(timezone).add({ days: 1 }).startOfDay();
    const rollover = midnight ? window.setTimeout(refreshVisible, midnight.epochMilliseconds - Date.now()) : undefined;
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(rollover);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [timezone, request, pending]);

  const currentDate = !snapshot?.timezone || clinicDate(snapshot.timezone, snapshot.now) === clinicDate(snapshot.timezone, request);
  return {
    snapshot: snapshot?.request === request || currentDate ? snapshot : undefined,
    pending,
    refresh: () => setRequest(new Date()),
  };
}

function reviewDays(days: PatientDay[], date: string, timezone: string, now: Date) {
  const upcoming: {
    id: string; at: string; when: number; name: string; strengthForm: string; patient: Patient;
    ordinal: number; checklistDose: boolean;
  }[] = [];
  let incomplete = false;
  const attention = days.flatMap((row) => {
    const { patient } = row;
    if ('issue' in row) {
      if (row.issue === 'Schedule unavailable') incomplete = true;
      return [{ patient, issues: [row.issue], past: 0 }];
    }
    const { day } = row;
    const { doses, attention: issues } = summarizeDoses(day);
    if (day.timezone !== timezone) {
      issues.push('Schedule timezone differs from clinic settings — review schedule');
      return [{ patient, issues, past: 0 }];
    }
    const checklistIds = new Set(day.obligations.map(({ id }) => id));
    let past = 0;
    for (const { status, obligation } of doses) {
      const at = obligation?.currentPlannedAt;
      if (!at || (status !== 'pending' && status !== 'delayed') || clinicDate(timezone, new Date(at)) !== date) continue;
      const when = Date.parse(at);
      if (when < now.getTime()) {
        if (status === 'pending') past++;
      } else if (day.scheduleStatus === 'approved' && !day.needsRefresh) {
        const { name, strengthForm } = obligation.medication.rules;
        const { id, ordinal } = obligation;
        upcoming.push({ id, at, when, name, strengthForm, patient, ordinal, checklistDose: checklistIds.has(id) });
      }
    }
    return issues.length || past ? [{ patient, issues, past }] : [];
  });
  upcoming.sort((a, b) => a.when - b.when);
  return { attention, upcoming, incomplete };
}

const upcomingLimit = 10;

export function Today() {
  const { snapshot, pending, refresh } = useToday();
  const { timezone, patientCount, days, now, error } = snapshot ?? {};
  const date = timezone && now ? clinicDate(timezone, now) : '';
  const review = days && timezone && now && patientCount ? reviewDays(days, date, timezone, now) : null;
  const complete = !pending && review && !review.incomplete;
  const scheduleLink = (patient: Patient, doseId?: string, label?: string) => (
    <Link className="font-semibold text-blue-800 underline" aria-label={label}
      to={patientUrl(patient.id, 'Schedule', date) + (doseId ? '#' + encodeURIComponent(doseHeadingId(doseId)) : '')}>{patient.name}</Link>
  );

  return <>
    <div className="page-heading">
      <div>
        <h1>Today</h1>
        {date && <p className="muted">
          <time dateTime={date}>{new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: timezone }).format(now)}</time>
        </p>}
      </div>
      <button type="button" disabled={pending} onClick={refresh}>Refresh</button>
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
          {past > 0 && <p className="patient-attention">Past planned time — no outcome recorded ({past})</p>}
        </li>)}
      </ul>
      {complete && !review.attention.length && <p className="muted">Nothing needs attention.</p>}
    </section>
    <section className="card" aria-labelledby="today-upcoming">
      <h2 id="today-upcoming">Coming up</h2>
      <ol className="daily-list">
        {timezone && review?.upcoming.slice(0, upcomingLimit).map(({ id, patient, name, strengthForm, at, ordinal, checklistDose }) => {
          const time = plannedTime(at, date, timezone);
          return <li key={patient.id + '/' + id}>
            <div className="timeline-dose-row">
              <time className="font-semibold" dateTime={at}>{time}</time>
              {checklistDose ? scheduleLink(patient, id, [patient.name, name, 'Dose ' + ordinal, time].join(' · ')) : scheduleLink(patient)}
              <span className="timeline-medication">{name}{strengthForm && ' · ' + strengthForm}</span>
            </div>
          </li>;
        })}
      </ol>
      {complete && !review.upcoming.length && <p className="muted">No upcoming doses.</p>}
      {review && review.upcoming.length > upcomingLimit && <p className="muted mt-2">
        Showing {upcomingLimit} of {review.upcoming.length} upcoming doses.
      </p>}
    </section>
  </>;
}
