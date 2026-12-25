import { useClinicSettings } from '../clinic-resource';
import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import { groupAttendanceStatuses, type GroupAttendance, type GroupAttendanceStatus,
  type GroupAttendanceWrite, type GroupParticipant, type GroupSession } from '@medspread/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LoadError, useResource } from '../catalog/resource';
import { sameTimeZone } from '../days/clinic-time';
import { clinicDate, useRecordWrite } from '../days/day-store';
import { patientUrl } from '../patients/patient-tabs';
import { formatTime } from '../time';
import './Groups.css';

const statuses: Record<GroupAttendanceStatus, string> = {
  attended: 'Attended', missed: 'Missed', declined: 'Declined',
};

function isClinicDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false;
  try {
    return Temporal.PlainDate.from(date).toString() === date;
  } catch {
    return false;
  }
}

function Roster({ date, clinicZone }: { date: string; clinicZone: string | undefined }) {
  const resource = useResource<GroupSession[]>('/staff/groups?date=' + date, []);
  const write = useRecordWrite(resource.retry);
  const [notice, setNotice] = useState('');
  const sessions = resource.data.get({ noproxy: true });
  const loading = resource.loading.get();
  const failure = resource.failure.get();

  async function save(event: FormEvent<HTMLFormElement>, sessionId: string, participant: Immutable<GroupParticipant>) {
    event.preventDefault();
    if (loading || write.busy) return;
    const choice = new FormData(event.currentTarget).get('status');
    const status = groupAttendanceStatuses.find((value) => value === choice);
    if (!status || status === participant.attendance?.status) return;
    setNotice('');
    const body: Omit<GroupAttendanceWrite, 'idempotencyKey'> = {
      sessionId, status, expectedDayVersion: participant.dayVersion, expectedVersion: participant.attendance?.version ?? 0,
    };
    const path = '/staff/groups/assignments/' + encodeURIComponent(participant.assignmentId) + '/attendance';
    const saved = await write.submit<GroupAttendance>(path, 'PUT', body);
    if (!saved) return;
    resource.data.set((current) => current.map((session) => session.id !== sessionId ? session : {
      ...session, participants: session.participants.map((row) => row.assignmentId === participant.assignmentId ? { ...row, attendance: saved } : row),
    }));
    setNotice('Attendance saved for ' + participant.patientName + '.');
  }

  return <>
    {notice && <p className="groups-notice" role="status">{notice}</p>}
    {write.failure && <p role="alert" className="error">{write.failure}</p>}
    {loading && <p className="muted text-sm" role="status">Loading groups…</p>}
    {failure ? <LoadError message={failure} retry={resource.retry} /> : <>
      {!loading && sessions.length === 0 && <p className="card muted text-sm">No scheduled groups on this date.</p>}
      {sessions.map((session) => <details className="card groups-session" key={session.id}>
        <summary>
          <span className="groups-time"><time dateTime={session.startTime}>{formatTime(session.startTime)}</time>{' '}
            <span className="muted">{session.durationMinutes} min
              {(!clinicZone || !sameTimeZone(clinicZone, session.timezone)) && ' · ' + session.timezone}</span>
          </span>
          <strong>{session.name}</strong>
        </summary>
        <ul className="groups-roster" aria-label="Expected participants">
          {session.participants.map((participant) => <li key={participant.assignmentId}>
            <Link to={patientUrl(participant.patientId, 'Schedule', date)}>
              {participant.patientName}
            </Link>
            <form className="groups-attendance" onSubmit={(event) => void save(event, session.id, participant)}>
              <label>Attendance
                <select key={`${participant.dayVersion}:${participant.attendance?.version ?? 0}`} name="status" required
                  aria-label={'Attendance for ' + participant.patientName} disabled={loading || write.busy}
                  defaultValue={participant.attendance?.status ?? ''}>
                  <option value="" disabled>Not recorded</option>
                  {groupAttendanceStatuses.map((status) => <option key={status} value={status}>{statuses[status]}</option>)}
                </select>
              </label>
              <button type="submit" disabled={loading || write.busy}
                aria-label={'Save attendance for ' + participant.patientName}>Save</button>
            </form>
          </li>)}
        </ul>
      </details>)}
    </>}
  </>;
}

export function Groups() {
  const [params, setParams] = useSearchParams();
  const routeDate = params.get('date');
  const settings = useClinicSettings();
  // While settings load or after a failure, each group keeps its own timezone line.
  const timezone = settings.loading.get() || settings.failure.get() ? undefined : settings.data.get({ noproxy: true })?.timezone;
  const date = routeDate ?? (timezone ? clinicDate(timezone, new Date()) : '');
  const valid = isClinicDate(date) && params.getAll('date').length <= 1;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);

  return <div className="groups-page">
    <div className="page-heading">
      <h1 ref={heading} tabIndex={-1}>Groups</h1>
      <Link className="nav-link" to="/">Back to Today</Link>
    </div>
    <div className="groups-date">
      <label>Clinic date
        <input type="date" min="0001-01-01" max="9999-12-31" value={valid ? date : ''}
          onChange={(event) => { if (isClinicDate(event.target.value)) setParams({ date: event.target.value }); }} />
      </label>
    </div>
    {valid ? <Roster key={date} date={date} clinicZone={timezone} />
      : routeDate !== null ? <p role="alert" className="error">Choose a valid clinic date.</p>
        : settings.loading.get() ? <p role="status">Loading clinic settings…</p>
          : settings.failure.get() && <LoadError message={settings.failure.get()} retry={settings.retry} />}
  </div>;
}
