import { useClinicSettings } from './clinic-resource';
import { Temporal } from '@js-temporal/polyfill';
import type { AdministrationStatus, CareRequest, HandoffCorrection, Patient, PatientDaySummary } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { LoadError, useResource } from './catalog/resource';
import { ClinicTimeField, clinicTimestamp, plannedTime, sameTimeZone } from './days/clinic-time';
import { useDayRefresh } from './days/day-refresh';
import { clinicDate } from './days/day-store';
import { doseHeadingId } from './days/dose-checklist';
import { previousDate, unrecordedDoses } from './days/unrecorded';
import { patientUrl } from './patients/patient-tabs';
import { groupRequests, requestStatusLabel, visitationRowId, VisitorDetails } from './requests/RequestList';
import './ShiftHandoff.css';

const outcomes: Record<AdministrationStatus, string> = {
  pending: 'Pending', given: 'Given', delayed: 'Delayed', missed: 'Missed', refused: 'Refused',
};

function Timestamp({ instant, timezone }: { instant: string; timezone: string }) {
  return <time dateTime={instant}>{clinicTimestamp(instant, timezone, true)}</time>;
}

function Corrections({ since, timezone }: { since: string; timezone: string }) {
  const resource = useResource<HandoffCorrection[]>('/staff/handoff/corrections?' + new URLSearchParams({ since }), []);
  const rows = resource.data.get({ noproxy: true });
  const loading = resource.loading.get();
  const failure = resource.failure.get();
  return <section className="card" aria-labelledby="handoff-corrections">
    <h2 id="handoff-corrections">Corrected outcomes</h2>
    <p className="muted">Since <Timestamp instant={since} timezone={timezone} />. Latest corrections first.</p>
    {loading ? <p role="status">Loading corrections…</p> : failure ? <p role="alert" className="error">
      Corrections could not be loaded. {failure} Use Refresh handoff to retry.
    </p> : rows.length ? <ol className="handoff-list">
      {rows.map((row) => <li key={row.id}>
        <p className="handoff-time">Recorded <Timestamp instant={row.recordedAt} timezone={timezone} /></p>
        <Link to={patientUrl(row.patientId, 'Schedule', row.dayDate) + '#' + encodeURIComponent(doseHeadingId(row.obligationId))}>{row.patientName}</Link>
        <p>{row.medicationName ?? 'Medication details unavailable'}{row.strengthForm && ' · ' + row.strengthForm} · Dose {row.ordinal}</p>
        <p>Before correction · {outcomes[row.previousStatus]}{row.previousOccurredAt && <> at <Timestamp instant={row.previousOccurredAt} timezone={timezone} /></>}</p>
        <p>After correction · {outcomes[row.status]}{row.occurredAt && <> at <Timestamp instant={row.occurredAt} timezone={timezone} /></>}</p>
      </li>)}
    </ol> : <p className="muted">No corrections recorded since the selected start.</p>}
  </section>;
}

function Unrecorded({ date, timezone: clinicZone }: { date: string; timezone: string }) {
  const roster = useResource<Patient[]>('/patients', []);
  const resource = useResource<PatientDaySummary[]>('/patient-day-summaries?date=' + date, []);
  const loading = roster.loading.get() || resource.loading.get();
  const failure = roster.failure.get() || resource.failure.get();
  const { rows, incomplete } = unrecordedDoses(roster.data.get({ noproxy: true }), resource.data.get({ noproxy: true }), date);
  return <section className="card" aria-labelledby="handoff-unrecorded">
    <h2 id="handoff-unrecorded">Yesterday’s unrecorded doses</h2>
    <p className="muted">Previous clinic day · <time dateTime={date}>{date}</time></p>
    <Link className="nav-link" to={'/staff/rounds?date=' + date}>Record in yesterday’s rounds</Link>
    {loading ? <p role="status">Loading yesterday’s doses…</p> : failure ? <p role="alert" className="error">
      Yesterday’s doses could not be loaded. {failure} Use Refresh handoff to retry.
    </p> : <>
      {incomplete && <p role="alert" className="error">
        Some of yesterday’s schedules are unavailable, so doses may be missing here. Use Refresh handoff to retry.
      </p>}
      {rows.length ? <ul className="handoff-list">
        {rows.map(({ patient, timezone, doses }) => <li key={patient.id}>
          <strong>{patient.name}</strong>
          <ul aria-label={'Unrecorded doses for ' + patient.name}>
            {doses.map(({ id, ordinal, status, currentPlannedAt, medication: { rules } }) => <li key={id}>
              <Link to={patientUrl(patient.id, 'Schedule', date) + '#' + encodeURIComponent(doseHeadingId(id))}
                aria-label={[patient.name, rules.name, rules.strengthForm, 'Dose ' + ordinal].filter(Boolean).join(' · ')}>
                {[rules.name, rules.strengthForm, 'Dose ' + ordinal].filter(Boolean).join(' · ')}
              </Link>
              <p className="muted">
                {currentPlannedAt ? <>Planned <time dateTime={currentPlannedAt}>{plannedTime(currentPlannedAt, date, timezone)}</time></>
                  : 'No planned time'}{!sameTimeZone(timezone, clinicZone) && ' · ' + timezone}
                {' · '}{status === 'delayed' ? 'Delayed' : 'No outcome recorded'}
              </p>
            </li>)}
          </ul>
        </li>)}
      </ul> : !incomplete && <p className="muted">No unrecorded doses from yesterday.</p>}
    </>}
  </section>;
}

function ScheduleReview({ date, timezone }: { date: string; timezone: string }) {
  const roster = useResource<Patient[]>('/patients', []);
  const resource = useResource<PatientDaySummary[]>('/patient-day-summaries?date=' + date, []);
  const patients = roster.data.get({ noproxy: true }).filter(({ archivedAt }) => !archivedAt);
  const byPatient = new Map(resource.data.get({ noproxy: true }).map((row) => [row.patientId, row]));
  const loading = roster.loading.get() || resource.loading.get();
  const failure = roster.failure.get() || resource.failure.get();
  const rows = patients.flatMap(({ id, name }) => {
    const row = byPatient.get(id);
    if (!row) return [{ id, name, issue: 'Schedule unavailable' }];
    if ('issue' in row) return [{ id, name, issue: row.issue }];
    const { day } = row;
    const issues = [
      !sameTimeZone(day.timezone, timezone) && 'Schedule timezone differs from clinic settings',
      day.scheduleStatus === 'needs-review' && 'Schedule needs updating',
      day.needsRefresh && 'Review inherited settings',
      day.scheduleStatus === 'draft' && 'Schedule not generated',
    ].filter(Boolean);
    return issues.length ? [{ id, name, issue: issues.join(' · ') }] : [];
  });
  const incomplete = rows.some(({ issue }) => issue === 'Schedule unavailable');
  return <section className="card" aria-labelledby="handoff-schedules">
    <h2 id="handoff-schedules">Schedules needing review</h2>
    <p className="muted">Current clinic day · <time dateTime={date}>{date}</time></p>
    {loading ? <p role="status">Loading schedules…</p> : failure ? <p role="alert" className="error">
      Schedules could not be loaded. {failure} Use Refresh handoff to retry.
    </p> : <>
      {incomplete && <p role="alert" className="error">Schedules are incomplete. Use Refresh handoff to retry.</p>}
      {rows.length ? <ul className="handoff-list">
        {rows.map(({ id, name, issue }) => <li key={id}>
          <Link to={patientUrl(id, 'Schedule', date)}>{name}</Link>
          <p className="patient-attention">{issue}</p>
        </li>)}
      </ul> : <p className="muted">No current schedules need review.</p>}
    </>}
  </section>;
}

function OpenRequests({ timezone }: { timezone: string }) {
  const resource = useResource<CareRequest[]>('/staff/requests/all', []);
  const rows = groupRequests(resource.data.get({ noproxy: true }).filter(({ status }) => status === 'sent' || status === 'in-progress'));
  const loading = resource.loading.get();
  const failure = resource.failure.get();
  return <section className="card" aria-labelledby="handoff-requests">
    <h2 id="handoff-requests">Open requests</h2>
    {loading ? <p role="status">Loading requests…</p> : failure ? <p role="alert" className="error">
      Open requests could not be loaded. {failure} Use Refresh handoff to retry.
    </p> : rows.length ? <ul className="handoff-list">
      {rows.map((row) => <li key={row.id}>
        <p className="handoff-time">Requested <Timestamp instant={row.createdAt} timezone={timezone} /></p>
        <strong>{row.patientName}</strong> · {'visitors' in row
          ? row.visitors.length + (row.visitors.length === 1 ? ' visitor' : ' visitors') + ' pending approval'
          : requestStatusLabel(row.status, false)}
        {'visitors' in row ? <ul className="visitors-list" aria-label="Pending visitors">
          {row.visitors.map((visitor) => <li key={visitor.id} className="visitor-row">
            <strong className="wrap-anywhere">{visitor.visitorName}</strong>
            <VisitorDetails visitor={visitor} />
          </li>)}
        </ul> : 'meal' in row ? <>
          <p>{row.meal} replacement · <time dateTime={row.mealDate}>{row.mealDate}</time></p>
          {row.notes && <p className="whitespace-pre-wrap">{row.notes}</p>}
        </> : <p className="whitespace-pre-wrap">{row.message}</p>}
        <Link to={'visitors' in row ? '/staff/requests?tab=visitors#' + encodeURIComponent(visitationRowId(row.id))
          : 'meal' in row ? '/staff/requests?tab=meals' : '/staff/requests'}>
          {'visitors' in row ? 'Visitation requests' : 'meal' in row ? 'Meal replacement requests' : 'Messages'}
        </Link>
      </li>)}
    </ul> : <p className="muted">No open requests.</p>}
  </section>;
}

function Handoff({ timezone, refreshSettings, refreshingSettings }: {
  timezone: string; refreshSettings: () => void; refreshingSettings: boolean;
}) {
  const [since, setSince] = useState(() => Temporal.Now.zonedDateTimeISO(timezone).startOfDay().toInstant().toString());
  const [now, setNow] = useState(() => new Date());
  const [revision, setRevision] = useState(0);
  const [startError, setStartError] = useState('');
  const date = clinicDate(timezone, now);
  useDayRefresh(timezone, now, false, setNow);

  function selectStart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get('clinicTimestamp') ?? '');
    if (!value || Date.parse(value) > Date.now()) {
      setStartError(value ? 'Shift start must be at or before the current time.' : 'Choose a valid shift start date and time.');
      return;
    }
    setStartError('');
    setNow(new Date());
    setSince(new Date(value).toISOString());
  }

  function refresh() {
    setNow(new Date());
    setRevision((current) => current + 1);
    refreshSettings();
  }

  return <>
    <div className="card handoff-controls">
      <form onSubmit={selectStart}>
        <ClinicTimeField key={timezone} label="Shift start time" dateLabel="Shift start date" timezone={timezone} initial={since} step={60} />
        <button type="submit" className="primary">Apply shift start</button>
        {startError && <p role="alert" className="error">{startError}</p>}
      </form>
      <button type="button" onClick={refresh} disabled={refreshingSettings}>Refresh handoff</button>
    </div>
    <Unrecorded key={'unrecorded' + date + revision} date={previousDate(date)} timezone={timezone} />
    <Corrections key={since + revision} since={since} timezone={timezone} />
    <ScheduleReview key={date + revision} date={date} timezone={timezone} />
    <OpenRequests key={revision} timezone={timezone} />
  </>;
}

export function ShiftHandoff() {
  const settings = useClinicSettings();
  const timezone = settings.data.get({ noproxy: true })?.timezone;
  const loading = settings.loading.get();
  const failure = settings.failure.get();
  return <div className="handoff-page">
    <div className="page-heading">
      <div><h1>Shift handoff</h1>{timezone && <p className="muted">Clinic time · {timezone}</p>}</div>
      <Link className="nav-link" to="/">Back to Today</Link>
    </div>
    {timezone ? <>
      {loading && <p role="status">Refreshing clinic settings…</p>}
      {failure && <p role="alert" className="error">Clinic settings could not be refreshed. {failure} Times use the last available clinic timezone.</p>}
      <Handoff timezone={timezone} refreshSettings={settings.retry} refreshingSettings={loading} />
    </> : loading ? <p role="status">Loading clinic settings…</p>
      : <LoadError message={'Clinic settings could not be loaded. ' + failure} retry={settings.retry} />}
  </div>;
}
