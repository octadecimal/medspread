import type { PatientActivityEntry, PatientActivityPage, ScheduleActivityAction } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import { Fragment } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LoadError, useResource } from '../catalog/resource';
import { clinicTimestamp, sameTimeZone } from '../days/clinic-time';
import { clinicDate } from '../days/day-store';
import { doseHeadingId, statusLabels } from '../days/dose-checklist';
import { requestRowId, requestStatusLabel, visitationRowId, visitationSummary, VisitorDetails } from '../requests/RequestList';
import { patientUrl } from './patient-tabs';

const scheduleLabels: Record<ScheduleActivityAction, string> = {
  'medication-changed': 'Medication settings saved',
  'group-changed': 'Event settings saved',
  'medication-window-changed': 'Medication window saved',
  'inherited-settings-refreshed': 'Inherited settings refreshed',
  'schedule-applied': 'Schedule applied',
  'schedule-generated': 'Schedule generated automatically',
  'dose-pinned': 'Dose time pinned',
  'dose-unpinned': 'Dose time unpinned',
};

function recordingZone(entry: PatientActivityEntry, clinicZone: string) {
  return entry.kind === 'administration' ? entry.timezone : clinicZone;
}

function ActivityRow({ entry, patientId, timezone }: { entry: PatientActivityEntry; patientId: string; timezone: string }) {
  const dose = entry.kind === 'administration';
  const schedule = entry.kind === 'schedule';
  const visitor = entry.kind === 'visitor-request';
  const request = !dose && !schedule;
  const zone = recordingZone(entry, timezone);
  // A dose is shown in its patient day's timezone, so name it when that isn't the clinic's.
  const otherZone = !sameTimeZone(zone, timezone) && ' · ' + zone;
  const title = dose ? (entry.eventKind === 'correction' ? 'Corrected outcome' : 'Recorded outcome')
    : schedule ? scheduleLabels[entry.action]
      : visitor ? 'Visitation requested' : entry.kind === 'meal-request' ? 'Meal replacement requested' : 'Message request sent';
  const link = dose || schedule
    ? patientUrl(patientId, 'Schedule', entry.dayDate) + (entry.obligationId ? '#' + encodeURIComponent(doseHeadingId(entry.obligationId)) : '')
    : '/staff/requests' + (visitor ? '?tab=visitors' : entry.kind === 'meal-request' ? '?tab=meals' : '') + '#' +
      encodeURIComponent(visitor ? visitationRowId(entry.id) : requestRowId(entry.id));
  return <li className="patient-activity-entry">
    <header>
      <h4>{title}</h4>
      {visitor ? <span className="status-tag">{visitationSummary(entry.visitors)}</span>
        : (dose || request) && <span className="status-tag" data-status={entry.status}>
          {dose ? statusLabels[entry.status] : <><span className="sr-only">Current status · </span>{requestStatusLabel(entry.status, false)}</>}
        </span>}
    </header>
    {dose && <p>{[entry.medicationName, 'Dose ' + entry.ordinal].filter(Boolean).join(' · ')}</p>}
    {schedule && <p>Patient day <time dateTime={entry.dayDate}>{entry.dayDate}</time></p>}
    {entry.kind === 'meal-request' && <>
      <p>{entry.meal} · <time dateTime={entry.mealDate}>{entry.mealDate}</time></p>
      {entry.notes && <p className="patient-activity-note">{entry.notes}</p>}
    </>}
    {visitor && <ul className="visitors-list" aria-label="Visitors">
      {entry.visitors.map((person) => <li key={person.id} className="visitor-row">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <strong className="wrap-anywhere">{person.visitorName}</strong>
          <span className="status-tag" data-status={person.status}>{requestStatusLabel(person.status, true)}</span>
        </div>
        <VisitorDetails visitor={person} />
      </li>)}
    </ul>}
    {entry.kind === 'message-request' && <p className="patient-activity-note">{entry.message}</p>}
    <footer>
      <div className="muted">
        {dose && entry.occurredAt && <p>Actual time <time dateTime={entry.occurredAt}>{clinicTimestamp(entry.occurredAt, zone)}</time>{otherZone}</p>}
        <p>{request ? 'Requested' : 'Recorded'} <time dateTime={entry.recordedAt}>{clinicTimestamp(entry.recordedAt, zone)}</time>{otherZone}
          {dose && entry.staffDisplayName && ' · ' + entry.staffDisplayName}</p>
      </div>
      <Link className="patient-activity-link" to={link}>
        {dose || (schedule && entry.obligationId) ? 'Open dose record' : schedule ? 'Open patient schedule' : 'Open request'}
      </Link>
    </footer>
  </li>;
}

export function PatientActivity({ patientId, timezone }: { patientId: string; timezone: string }) {
  const [search, setSearch] = useSearchParams();
  const requestedPage = Number(search.get('page') ?? 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage >= 1 && requestedPage <= 1_000_000 ? requestedPage : 1;
  const path = '/patients/' + encodeURIComponent(patientId) + '/activity?page=' + page;
  const resource = useResource<PatientActivityPage | null>(path, null);
  const loading = resource.loading.get() || resource.requestPath.get() !== path;
  const failure = resource.failure.get();
  const data = resource.data.get({ noproxy: true });
  const valid = data && Array.isArray(data.entries) && typeof data.hasMore === 'boolean';
  const dates = valid && data.entries.map((entry) => clinicDate(recordingZone(entry, timezone), new Date(entry.recordedAt)));

  function go(next: number) {
    const query = new URLSearchParams(search);
    if (next === 1) query.delete('page');
    else query.set('page', String(next));
    setSearch(query);
  }

  return <section className="patient-activity" aria-labelledby="activity-heading">
    <header>
      <h2 id="activity-heading">Patient activity</h2>
      <p className="muted">Older schedule history is unavailable. Schedule changes appear here once recorded.</p>
    </header>
    {loading ? <p role="status">Loading activity…</p>
      : failure || !valid || !dates ? <LoadError message={failure || 'Activity history could not be read.'} retry={resource.retry} /> : <>
      {data.entries.length ? <ol className="patient-activity-list" aria-label="Activity entries">
        {data.entries.map((entry, index) => {
          const date = dates[index]!;
          return <Fragment key={entry.kind + '-' + entry.id}>
            {date !== dates[index - 1] && <li role="presentation" className="patient-activity-date">
              <h3><time dateTime={date}>{Temporal.PlainDate.from(date).toLocaleString('en-US', { dateStyle: 'full' })}</time></h3>
            </li>}
            <ActivityRow entry={entry} patientId={patientId} timezone={timezone} />
          </Fragment>;
        })}
      </ol> : <p className="muted">No activity on this page.</p>}
      {(page > 1 || data.hasMore) && <div className="actions mt-3">
        <button type="button" disabled={page === 1} onClick={() => go(page - 1)}>Newer entries</button>
        <button type="button" disabled={!data.hasMore} onClick={() => go(page + 1)}>Older entries</button>
      </div>}
    </>}
  </section>;
}
