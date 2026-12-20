import { useClinicSettings } from '../clinic-resource';
import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import { defaultPatientUsername, type ClinicSettings, type DaySummary, type NewPatientInput, type Patient, type PatientDaySummary } from '@medspread/contracts';
import { memo, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { Breadcrumb } from '../Breadcrumb';
import { LoadError, useResource } from '../catalog/resource';
import { DayWorkspace, readWindow, WindowFields } from '../days/day-settings';
import { clinicDate, useRecordWrite } from '../days/day-store';
import { summarizeDoses } from '../days/dose-summary';
import { formatWindow } from '../time';
import { RouteError } from '../RouteError';
import { PatientPanel, patientTabs, PatientTabs, patientTabLabel, patientUrl, type PatientTab } from './patient-tabs';
import { PatientActivity } from './PatientActivity';
import { PatientWeek } from './PatientWeek';

const firstDay = Temporal.PlainDate.from('0001-01-01');
const lastDay = Temporal.PlainDate.from('9999-12-31');
const lastWeekStart = lastDay.subtract({ days: 6 });

function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false;
  try {
    return Temporal.PlainDate.from(date).toString() === date;
  } catch {
    return false;
  }
}

function DoseProgress({ day }: { day: Immutable<DaySummary> }) {
  const { doses, given, attention } = summarizeDoses(day);
  const total = doses.length;

  return <>
    <span>{total ? `${given} of ${total} given` : 'No doses'}</span>
    {total > 0 && <progress aria-hidden="true" data-complete={given === total} value={given} max={total} />}
    {attention.length > 0 && <span className="patient-attention">{attention.join(' · ')}</span>}
  </>;
}

const PatientRow = memo(function PatientRow({ patient, today, clinicStatus, revision, summary, batchLoading }: {
  patient: Patient; today: string; clinicStatus: string; revision: number;
  summary: Immutable<PatientDaySummary> | undefined; batchLoading: boolean;
}) {
  const archived = Boolean(patient.archivedAt);
  const [targetedDate, setTargetedDate] = useState('');
  const previousRevision = useRef(revision);
  useEffect(() => {
    if (previousRevision.current !== revision) {
      previousRevision.current = revision;
      setTargetedDate(today);
    }
  }, [revision, today]);
  const targeted = Boolean(today) && !archived && targetedDate === today;
  const path = '/patient-day-summaries?date=' + today + '&patientId=' + encodeURIComponent(patient.id);
  const resource = useResource<PatientDaySummary[]>(path, [], targeted, revision);
  const loading = targeted ? resource.requestPath.get() !== path || resource.loading.get() : batchLoading;
  const current = targeted ? (resource.failure.get() ? undefined
    : resource.data.get({ noproxy: true }).find(({ patientId }) => patientId === patient.id)) : summary;
  const day = current && 'day' in current && current.day.date === today ? current.day : undefined;
  const missing = current && 'issue' in current && current.issue === 'No schedule yet';
  const unavailable = Boolean(today && !archived && !loading && !missing && !day);
  const descriptionId = useId();

  return <li>
    <Link className="patient-row" id={'patient-row-' + patient.id} aria-label={patient.name}
      aria-describedby={`${descriptionId}-window ${descriptionId}-summary`} to={patientUrl(patient.id, 'Schedule', today)}>
      <span className="patient-name">{patient.name}</span>
      <span className="patient-window muted" id={descriptionId + '-window'}>
        {patient.medicationWindow ? formatWindow(patient.medicationWindow) : 'Uses clinic window'}
      </span>
      <span className="patient-progress" id={descriptionId + '-summary'}>
        {archived ? 'Archived' : !today ? clinicStatus : loading ? 'Loading doses…' : missing ? 'No schedule yet'
          : unavailable ? 'Dose summary unavailable' : day && <DoseProgress day={day} />}
      </span>
    </Link>
    {unavailable && <div className="patient-retry">
      <button type="button" aria-label={'Retry dose summary for ' + patient.name} onClick={() => {
        setTargetedDate(today);
        resource.retry();
      }}>Retry</button>
    </div>}
  </li>;
});

function PatientRows({ rows, today, clinicStatus, dayRevisions }: {
  rows: readonly Patient[]; today: string; clinicStatus: string; dayRevisions: Record<string, number>;
}) {
  const path = '/patient-day-summaries?date=' + today;
  const resource = useResource<PatientDaySummary[]>(path, [], Boolean(today) && rows.some((row) => !row.archivedAt));
  const loading = resource.requestPath.get() !== path || resource.loading.get();
  const results = resource.data.get({ noproxy: true });
  const failure = resource.failure.get();
  const summaries = useMemo(() => new Map(results.map((summary) => [summary.patientId, summary])), [results]);
  return <ul aria-label="Patients">
    {rows.map((row) => <PatientRow key={row.id} patient={row} today={today}
      clinicStatus={clinicStatus} revision={dayRevisions[row.id] ?? 0}
      batchLoading={!row.archivedAt && loading} summary={loading || failure ? undefined : summaries.get(row.id)} />)}
  </ul>;
}

function PatientForm({ patient, reload, onSaved, onCancel }: {
  patient?: Patient;
  reload: () => void;
  onSaved: (patient: Patient) => void;
  onCancel: () => void;
}) {
  const write = useRecordWrite(reload);
  const [original] = useState(patient);
  const [name, setName] = useState(original?.name ?? '');
  const [customUsername, setCustomUsername] = useState<string>();
  const usernameHint = useId();
  const [missingBoundary, setMissingBoundary] = useState(false);
  const stale = original?.version !== patient?.version || write.error?.status === 409;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const window = readWindow(data);
    if (Boolean(window.start) !== Boolean(window.end)) {
      setMissingBoundary(true);
      return;
    }
    setMissingBoundary(false);
    const body = { name, medicationWindow: window.start ? window : null };
    const username = customUsername?.trim();
    const saved = original
      ? await write.submit<Patient>('/patients/' + original.id, 'PUT', { ...body, expectedVersion: original.version })
      : await write.submit<Patient>('/patients', 'POST', {
        ...body, ...(username && { username }), password: String(data.get('password')),
      } satisfies NewPatientInput);
    if (saved && (original || form.isConnected)) onSaved(saved);
  }
  return (
    <form className="card" onSubmit={(event) => void save(event)}>
      <h2>{patient ? 'Edit patient defaults' : 'Add patient'}</h2>
      <div className="fields">
        <label className="wide">Patient name<input name="name" value={name} onChange={(event) => setName(event.target.value)} required /></label>
        {!original && <>
          <label>Username
            <input name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby={usernameHint}
              value={customUsername ?? (name.trim() ? defaultPatientUsername(name) : '')}
              onChange={(event) => setCustomUsername(event.target.value)} />
          </label>
          <label>Password
            <input name="password" type="password" autoComplete="new-password" required maxLength={1024} />
          </label>
          <p className="wide muted" id={usernameHint}>You can edit the username. If the suggested username is taken, we add a number when you save.</p>
        </>}
        <WindowFields window={original?.medicationWindow ?? null} required={false} />
      </div>
      <p className="muted">Leave both times empty to use the clinic window.</p>
      {missingBoundary && <p role="alert" className="error">Enter both window times or clear both.</p>}
      {write.failure && <p role="alert" className="error">{write.failure}</p>}
      {stale && <p role="alert" className="error">Your draft is preserved. Cancel and reopen patient defaults to review the current values.</p>}
      <div className="actions">
        <button className="primary" disabled={write.busy || stale}>Save patient</button>
        <button type="button" onClick={onCancel} disabled={write.busy}>Cancel</button>
      </div>
    </form>
  );
}

function PatientWorkspaces({ weekStart, timezone, ...workspace }: ComponentProps<typeof DayWorkspace> & { weekStart: string; timezone: string }) {
  const { active, patient } = workspace;
  const showingWeek = active === 'Week';
  const showingHistory = active === 'Activity';
  const showingDay = !showingWeek && !showingHistory;
  const [visitedDay, setVisitedDay] = useState(showingDay);
  if (showingDay && !visitedDay) setVisitedDay(true);
  return <>
    {visitedDay ? <div hidden={!showingDay}><DayWorkspace {...workspace} /></div>
      : patientTabs.filter((tab) => tab !== 'Week' && tab !== 'Activity').map((tab) =>
        <PatientPanel key={tab} tab={tab} active={active}>{null}</PatientPanel>)}
    <PatientPanel tab="Week" active={active}>
      {showingWeek && (weekStart ? <PatientWeek patientId={patient.id} start={weekStart} />
        : <p className="card muted">Select a date to view the patient week.</p>)}
    </PatientPanel>
    <PatientPanel tab="Activity" active={active}>
      {showingHistory && <PatientActivity patientId={patient.id} timezone={timezone} />}
    </PatientPanel>
  </>;
}

function PatientDetails({ patient, active, routeDate, missingTab, reload, onSaved, clinic, onDayChanged }: {
  patient: Patient;
  active: PatientTab;
  routeDate: string | null;
  missingTab: boolean;
  reload: () => void;
  onSaved: (patient: Patient) => void;
  clinic: ClinicSettings | null;
  onDayChanged: () => void;
}) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const write = useRecordWrite(reload);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const date = routeDate ?? (clinic ? clinicDate(clinic.timezone, new Date()) : '');
  const day = validDate(date) ? Temporal.PlainDate.from(date) : null;
  const showingWeek = active === 'Week';
  const unit = showingWeek ? 'week' : 'day';
  const limit = showingWeek ? lastWeekStart : lastDay;
  const start = day && Temporal.PlainDate.compare(day, limit) > 0 ? limit : day;
  function moveDate(direction: -1 | 1) {
    if (!start) return;
    const target = start.add({ days: direction * (showingWeek ? 7 : 1) });
    const next = Temporal.PlainDate.compare(target, firstDay) < 0 ? firstDay
      : Temporal.PlainDate.compare(target, limit) > 0 ? limit : target;
    void navigate(patientUrl(patient.id, active, next.toString()));
  }
  async function archive() {
    const saved = await write.submit<Patient>('/patients/' + patient.id + '/archive', 'POST', { expectedVersion: patient.version });
    if (saved) { onSaved(saved); setArchiving(false); }
  }

  const defaults = <>
    <section className="card">
      <h3>Patient defaults</h3>
      {!patient.archivedAt && <div className="actions">
        <button type="button" onClick={() => setEditing(true)}>Edit patient defaults</button>
        <button type="button" onClick={() => setArchiving(true)}>Archive patient</button>
      </div>}
    </section>
      {editing && <PatientForm patient={patient} reload={reload} onSaved={(saved) => { onSaved(saved); setEditing(false); }}
        onCancel={() => setEditing(false)} />}
      {archiving && !patient.archivedAt && (
        <div className="card">
          <p>Archive {patient.name}? Existing days will remain available.</p>
          <div className="actions">
            <button type="button" disabled={write.busy} onClick={() => void archive()}>Confirm archive</button>
            <button type="button" disabled={write.busy} onClick={() => setArchiving(false)}>Cancel</button>
          </div>
          {write.failure && <p role="alert" className="error">{write.failure}</p>}
        </div>
      )}
  </>;
  return <>
    {(missingTab || (date && routeDate === null)) && <Navigate to={patientUrl(patient.id, active, date)} replace />}
    <div className="card patient-day-header">
      <div>
        <h1 className="patient-heading" ref={heading} tabIndex={-1}>{patient.name}</h1>
        {patient.username && <p className="muted [overflow-wrap:anywhere]">Username {patient.username}</p>}
        {patient.archivedAt && <p className="muted">Archived</p>}
      </div>
      {active !== 'Activity' && <div className="actions items-end">
        <button type="button" aria-label={'Previous ' + unit} disabled={!start || start.equals(firstDay)} onClick={() => moveDate(-1)}>Previous</button>
        <label>Patient day<input type="date" min="0001-01-01" max="9999-12-31" value={date} onChange={(event) => {
          const next = event.target.value;
          if (next !== date && validDate(next)) void navigate(patientUrl(patient.id, active, next));
        }} /></label>
        <button type="button" aria-label={'Next ' + unit} disabled={!start || start.equals(limit)} onClick={() => moveDate(1)}>Next</button>
        <button type="button" disabled={!clinic} onClick={() => {
          if (clinic) void navigate(patientUrl(patient.id, active, clinicDate(clinic.timezone, new Date())));
        }}>Today</button>
      </div>}
    </div>
    <PatientTabs active={active} select={(next) => {
      if (next !== active) void navigate(patientUrl(patient.id, next, date));
    }} />
    <PatientWorkspaces key={date} patient={patient} date={date} active={active} canCreate={Boolean(clinic)} weekStart={start?.toString() ?? ''}
      timezone={clinic?.timezone ?? 'UTC'}
      patientSettings={defaults} onPatientChanged={reload} onDayChanged={onDayChanged} />
  </>;
}

export function Patients() {
  const { patientId, tab } = useParams();
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const patients = useResource<Patient[]>('/patients', []);
  const rows = patients.data.get({ noproxy: true });
  const selected = rows.find((patient) => patient.id === patientId);
  const active = patientTabs.find((label) => label.toLowerCase() === (tab ?? 'schedule'));
  const routeDate = query.get('date');
  let routeError = '';
  if (patientId) {
    if (!active) routeError = 'Patient tab not found. Select a patient to open their schedule.';
    else if (routeDate !== null && (!validDate(routeDate) || query.getAll('date').length > 1)) {
      routeError = 'Invalid patient day. Use a valid date in YYYY-MM-DD format.';
    } else if (!selected && !patients.loading.get() && !patients.failure.get()) {
      routeError = 'Patient not found. Select a patient from the list.';
    }
  }

  const clinic = useClinicSettings();
  const [adding, setAdding] = useState(false);
  const returnFocusId = useRef('');
  const [dayRevisions, setDayRevisions] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => new Date());
  const clinicFailure = clinic.failure.get();
  const settings = clinic.data.get({ noproxy: true });
  const timezone = settings?.timezone;
  const today = timezone ? clinicDate(timezone, now) : '';
  const clinicStatus = clinicFailure ? 'Clinic settings unavailable' : 'Loading clinic settings…';

  useEffect(() => {
    if (patientId) {
      returnFocusId.current = patientId;
      setAdding(false);
    } else if (returnFocusId.current) {
      document.getElementById('patient-row-' + returnFocusId.current)?.focus();
      returnFocusId.current = '';
    }
  }, [patientId]);

  useEffect(() => {
    if (!timezone) return;
    const updateClock = () => {
      const next = new Date();
      if (clinicDate(timezone, next) !== today) setNow(next);
    };
    const midnight = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone)
      .add({ days: 1 }).startOfDay();
    const timer = window.setTimeout(updateClock, midnight.epochMilliseconds - Date.now());
    window.addEventListener('focus', updateClock);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', updateClock);
    };
  }, [now, timezone, today]);

  function refreshSummary(id: string) {
    setDayRevisions((current) => ({ ...current, [id]: (current[id] ?? 0) + 1 }));
  }
  function saved(patient: Patient) {
    patients.data.set((current) => [...current.filter((row) => row.id !== patient.id), patient]
      .sort((a, b) => a.name.localeCompare(b.name)));
    if (!patient.archivedAt) refreshSummary(patient.id);
  }

  const patientError = patients.failure.get() && <LoadError message={patients.failure.get()} retry={patients.retry} />;
  const clinicNotice = clinic.loading.get() ? <p role="status">Loading clinic settings…</p>
    : clinicFailure && <LoadError message={clinicFailure} retry={clinic.retry} />;

  if (routeError) return <RouteError message={routeError} />;
  if (patientId) return <>
    {selected && active ? <Breadcrumb parent={<Link to="/patients">Patients</Link>}
      record={<Link to={patientUrl(selected.id, 'Schedule', routeDate ?? today)}>{selected.name}</Link>} current={patientTabLabel(active)} />
      : <Link className="nav-link mb-3" to="/patients">Back to patients</Link>}
    {patientError}
    {selected && active ? <>
      {clinicNotice}
      <PatientDetails key={selected.id} patient={selected} active={active} routeDate={routeDate} missingTab={!tab}
        reload={patients.retry} onSaved={saved} clinic={settings}
        onDayChanged={() => refreshSummary(selected.id)} />
    </> : patients.loading.get() && <p role="status">Loading patients…</p>}
  </>;

  return (
    <>
      <div className="page-heading">
        <h1>Patients</h1>
        <button type="button" className="primary" disabled={patients.loading.get() || !!patients.failure.get() || adding}
          onClick={() => setAdding(true)}>Add patient</button>
      </div>
      {adding && <PatientForm reload={patients.retry} onSaved={(patient) => {
        saved(patient);
        setAdding(false);
        void navigate(patientUrl(patient.id, 'Schedule'));
      }} onCancel={() => setAdding(false)} />}
      {patientError}
      {patients.loading.get() && rows.length === 0 && <p role="status">Loading patients…</p>}
      {!patients.loading.get() && !patients.failure.get() && rows.length === 0 && <p className="card muted">No patients yet.</p>}
      {rows.length > 0 && <>
        {clinicNotice}
        <section className="card patient-list">
          {today && <h2>Today, <time dateTime={today}>{new Intl.DateTimeFormat('en-US', {
            dateStyle: 'long', timeZone: timezone,
          }).format(now)}</time></h2>}
          <div className="patient-list-labels muted" aria-hidden="true">
            <span>Patient</span><span>Default window</span><span>Today's doses</span>
          </div>
          <PatientRows rows={rows} today={today} clinicStatus={clinicStatus} dayRevisions={dayRevisions} />
        </section>
      </>}
    </>
  );
}
