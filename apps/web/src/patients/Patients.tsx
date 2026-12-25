import { useClinicSettings } from '../clinic-resource';
import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import { defaultPatientUsername, type ClinicSettings, type DaySummary, type NewPatientInput, type Patient, type PatientDaySummary } from '@medspread/contracts';
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { Breadcrumb } from '../Breadcrumb';
import { LoadError, useResource } from '../catalog/resource';
import { DayWorkspace, readWindow, WindowFields, type DayWindow } from '../days/day-settings';
import { clinicDate, useRecordWrite } from '../days/day-store';
import { DaySpread } from '../days/day-spread';
import { doseNode } from '../days/day-rail';
import { useDisplayClock } from '../days/display-clock';
import { summarizeDoses } from '../days/dose-summary';
import { formatWindow } from '../time';
import { RouteError } from '../RouteError';
import { PatientPanel, patientTabs, PatientTabs, patientTabLabel, patientUrl, type PatientTab } from './patient-tabs';
import { PatientActivity } from './PatientActivity';
import { PatientContext } from './PatientContext';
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

function PatientInitials({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '').join('').toLocaleUpperCase();
  // Drawn by CSS, so the initials are not part of the words a row shows.
  return <span className="patient-avatar" aria-hidden="true" data-initials={initials} />;
}

type Bounds = { start: number; end: number };

function useDirectoryScale(today: string, timezone: string) {
  const [outliers, setOutliers] = useState<Bounds[]>([]);
  const register = useCallback((bounds: Bounds) => {
    setOutliers(current => [...current, bounds]);
    return () => setOutliers(current => current.filter(value => value !== bounds));
  }, []);
  return useMemo(() => {
    if (!today) return null;
    const date = Temporal.PlainDate.from(today);
    const start = date.toZonedDateTime(timezone).epochMilliseconds;
    const end = date.add({ days: 1 }).toZonedDateTime(timezone).epochMilliseconds;
    const axis = {
      start: Math.min(start, ...outliers.map(bounds => bounds.start)),
      end: Math.max(end, ...outliers.map(bounds => bounds.end)),
    };
    return { start, end, axis, register };
  }, [today, timezone, outliers, register]);
}

function DoseProgress({ day, now, scale, textId, spreadId }: {
  textId: string; spreadId: string; day: Immutable<DaySummary>; now: number; scale: NonNullable<ReturnType<typeof useDirectoryScale>>;
}) {
  const { doses, given, attention } = summarizeDoses(day);
  const dots = doses.map(({ obligation, status }, index) => {
    const when = obligation?.currentPlannedAt ? Date.parse(obligation.currentPlannedAt) : Infinity;
    return { key: obligation?.id ?? 'unplaced-' + index, when, node: doseNode(status, when, now) };
  });
  const late = dots.filter(({ node }) => node === 'overdue').length;
  const slots = dots.map(dot => dot.when).filter(Number.isFinite);
  const first = Math.min(...slots);
  const last = Math.max(...slots);
  const { start, end, register } = scale;
  // A row can acquire an out-of-day dose on an individual retry, after the batch loaded.
  useLayoutEffect(() => {
    if (first < start || last > end) return register({ start: first, end: last });
  }, [first, last, start, end, register]);
  return <>
    {slots.length > 0 && <span className="contents" id={spreadId}>
      <DaySpread date={day.date} timezone={day.timezone} doses={dots} now={now} axis={scale.axis} />
    </span>}{' '}
    <span className="contents" id={textId}><span className="patient-given">{doses.length ? `${given} of ${doses.length} given` : 'No doses'}</span>{' '}
    {(late > 0 || attention.length > 0) && <span className="patient-exceptions">
      {late > 0 && <span className="patient-attention">{late} past planned time</span>}{' '}
      {attention.map((label) => <Fragment key={label}><span className="patient-attention"
        data-tone={label.endsWith('missed') ? 'missed' : label.endsWith('refused') ? 'refused' : undefined}>{label}</span>{' '}</Fragment>)}
    </span>}</span>
  </>;
}

function matching(patient: Patient, term: string) {
  const name = patient.name.toLowerCase().includes(term);
  return { matches: name || Boolean(patient.username?.toLowerCase().includes(term)), byUsername: !name };
}

const PatientRow = memo(function PatientRow({ patient, today, clinicStatus, revision, summary, batchLoading, now, scale, term }: {
  term: string; patient: Patient; today: string; clinicStatus: string; revision: number;
  scale: ReturnType<typeof useDirectoryScale>;
  summary: Immutable<PatientDaySummary> | undefined; batchLoading: boolean; now: number;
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
  const id = useId();
  const { matches, byUsername } = matching(patient, term);
  const textId = id + '-text';

  return <li hidden={!matches}>
    {/* The name repeats the row's visible words, so speech input can find it. */}
    <Link className="patient-row" id={'patient-row-' + patient.id} aria-labelledby={`${id}-name ${textId}`}
      aria-describedby={`${id}-window ${id}-spread`} to={patientUrl(patient.id, 'Schedule', today)}>
      <span className="patient-identity"><PatientInitials name={patient.name} />
        <span className="patient-name" id={id + '-name'}>{patient.name}
          {matches && byUsername && <> <span className="patient-username">{patient.username}</span></>}
        </span>
      </span>{' '}
      <span className="sr-only" id={id + '-window'}>
        {patient.medicationWindow ? 'Patient default window ' + formatWindow(patient.medicationWindow) : 'Uses clinic window'}
      </span>{' '}
      <div className="patient-progress">
        {archived ? <span className="patient-row-state" id={textId}>Archived</span>
          : !today ? <span className="patient-row-state" id={textId}>{clinicStatus}</span>
          : loading ? <span className="patient-row-state" id={textId}>Loading doses…</span>
          : missing ? <span className="patient-row-state" id={textId}>No schedule yet</span>
          : unavailable ? <span className="patient-row-state patient-attention" id={textId}>Dose summary unavailable</span>
          : day && scale && <DoseProgress day={day} now={now} scale={scale} textId={textId} spreadId={id + '-spread'} />}
      </div>{' '}
      <span className="patient-row-arrow" aria-hidden="true">›</span>
    </Link>
    {unavailable && <div className="patient-retry">
      <button type="button" aria-label={'Retry dose summary for ' + patient.name} onClick={() => {
        setTargetedDate(today);
        resource.retry();
      }}>Retry</button>
    </div>}
  </li>;
});

function PatientRows({ rows, today, timezone, clinicStatus, dayRevisions, now, term, query, archivedOpen, onArchivedToggle, onClear, onSettled }: {
  rows: readonly Patient[]; today: string; timezone: string; clinicStatus: string;
  dayRevisions: Record<string, number>; now: number;
  term: string; query: string; archivedOpen: boolean; onArchivedToggle: (open: boolean) => void;
  onClear: () => void; onSettled: () => void;
}) {
  const path = '/patient-day-summaries?date=' + today;
  const resource = useResource<PatientDaySummary[]>(path, [], Boolean(today) && rows.some((row) => !row.archivedAt));
  const loading = resource.requestPath.get() !== path || resource.loading.get();
  const results = resource.data.get({ noproxy: true });
  const failure = resource.failure.get();
  const summaries = useMemo(() => new Map(results.map((summary) => [summary.patientId, summary])), [results]);
  const scale = useDirectoryScale(today, timezone);
  // Row heights change when the summaries arrive, so the caller's scroll position is applied again then.
  useLayoutEffect(() => { if (!loading) onSettled(); }, [loading, onSettled]);
  const active = rows.filter((row) => !row.archivedAt);
  const archived = rows.filter((row) => row.archivedAt);
  const activeMatches = active.filter((row) => matching(row, term).matches).length;
  const archivedMatches = archived.filter((row) => matching(row, term).matches).length;
  const quoted = '“' + query.trim() + '”';
  const archivedCount = archivedMatches + (archivedMatches === 1 ? ' archived patient' : ' archived patients');
  const found = !term ? '' : !activeMatches && !archivedMatches ? 'No patients match ' + quoted
    : (activeMatches ? `${activeMatches} of ${active.length} active patients match ${quoted}` : 'No active patients match ' + quoted)
      + (archivedMatches ? ' · ' + archivedCount + (activeMatches ? '' : archivedMatches === 1 ? ' does' : ' do') : '');
  const list = (group: readonly Patient[], label: string, hidden: boolean) => <ul aria-label={label} hidden={hidden}>
    {group.map((row) => <PatientRow key={row.id} patient={row} today={today} scale={scale} term={term}
      clinicStatus={clinicStatus} now={now} revision={dayRevisions[row.id] ?? 0}
      batchLoading={!row.archivedAt && loading} summary={loading || failure ? undefined : summaries.get(row.id)} />)}
  </ul>;
  return <>
    <p className="patient-results" role="status">{found}</p>
    <div className="patient-list-labels" aria-hidden="true" hidden={!activeMatches}>
      <span>Patient</span><span>Today’s spread</span><span>Progress</span><span>Exceptions</span>
    </div>
    {list(active, 'Active patients', !activeMatches)}
    {term && !activeMatches && !archivedMatches && <div className="patient-empty">
      <p>Check the spelling, or clear the search to see everyone.</p>
      <button type="button" onClick={onClear}>Clear search</button>
    </div>}
    {archived.length > 0 && <details className="patient-archived" hidden={Boolean(term) && !archivedMatches}
      open={archivedOpen} onToggle={(event) => onArchivedToggle(event.currentTarget.open)}>
      <summary><b>Archived</b> {term ? `· ${archivedMatches} ${archivedMatches === 1 ? 'match' : 'matches'}` : '· ' + archived.length}</summary>
      {list(archived, 'Archived patients', false)}
    </details>}
  </>;
}

// Puts the list back where it was, unless the row would then be out of view.
function scrollBack(row: HTMLElement, top: number) {
  window.scrollTo(0, top);
  const box = row.getBoundingClientRect();
  if (box.top < 0 || box.bottom > window.innerHeight) row.scrollIntoView({ block: 'center' });
}

function PatientForm({ patient, reload, onSaved, onCancel }: {
  patient?: Patient;
  reload: () => void;
  onSaved: (patient: Patient) => void;
  onCancel: () => void;
}) {
  const write = useRecordWrite(reload);
  const [original] = useState(patient);
  const nameField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!original) nameField.current?.focus();
  }, [original]);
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
        <label className="wide">Patient name<input ref={nameField} name="name" value={name} onChange={(event) => setName(event.target.value)} required /></label>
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
  const [dayWindow, setDayWindow] = useState<DayWindow | null>(null);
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
    <PatientContext workspaceKey={active + '/' + date}>
      <div className="patient-day-header">
        <div className="patient-profile">
          <PatientInitials name={patient.name} />
          <div className="patient-heading-info">
            <h1 className="patient-heading" ref={heading} tabIndex={-1}>{patient.name}</h1>
            <div className="patient-heading-meta">
              {patient.username && <span>Username {patient.username}</span>}
              {dayWindow?.date === date
                ? <span>{dayWindow.windowSource === 'day' ? 'Daily window' : 'Medication window'} {formatWindow(dayWindow.medicationWindow)}</span>
                : patient.medicationWindow ? <span>Patient default window {formatWindow(patient.medicationWindow)}</span>
                : clinic && <span>Clinic default window {formatWindow(clinic.medicationWindow)}</span>}
              {patient.archivedAt && <span className="patient-archived">Archived</span>}
            </div>
          </div>
        </div>
        {active !== 'Activity' && <div className="patient-date-controls">
          <div className="patient-stepper" role="group" aria-label="Date navigation">
            <button type="button" aria-label={'Previous ' + unit} disabled={!start || start.equals(firstDay)}
              onClick={() => moveDate(-1)}><span aria-hidden="true">‹</span></button>
            <input aria-label="Patient day" type="date" min="0001-01-01" max="9999-12-31" value={date} onChange={(event) => {
              const next = event.target.value;
              if (next !== date && validDate(next)) void navigate(patientUrl(patient.id, active, next));
            }} />
            <button type="button" aria-label={'Next ' + unit} disabled={!start || start.equals(limit)}
              onClick={() => moveDate(1)}><span aria-hidden="true">›</span></button>
          </div>
          <button className="ghost" type="button" disabled={!clinic} onClick={() => {
            if (clinic) void navigate(patientUrl(patient.id, active, clinicDate(clinic.timezone, new Date())));
          }}>Today</button>
        </div>}
      </div>
      <PatientTabs active={active} select={(next) => {
        if (next !== active) void navigate(patientUrl(patient.id, next, date));
      }} />
    </PatientContext>
    <PatientWorkspaces key={date} patient={patient} date={date} active={active} canCreate={Boolean(clinic)} weekStart={start?.toString() ?? ''}
      timezone={clinic?.timezone ?? 'UTC'}
      patientSettings={defaults} onWindowRead={setDayWindow} onPatientChanged={reload} onDayChanged={onDayChanged} />
  </>;
}

export function Patients() {
  const { patientId, tab } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const patients = useResource<Patient[]>('/patients', []);
  const rows = patients.data.get({ noproxy: true });
  const selected = rows.find((patient) => patient.id === patientId);
  const active = patientTabs.find((label) => label.toLowerCase() === (tab ?? 'schedule'));
  const routeDate = params.get('date');
  let routeError = '';
  if (patientId) {
    if (!active) routeError = 'Patient tab not found. Select a patient to open their schedule.';
    else if (routeDate !== null && (!validDate(routeDate) || params.getAll('date').length > 1)) {
      routeError = 'Invalid patient day. Use a valid date in YYYY-MM-DD format.';
    } else if (!selected && !patients.loading.get() && !patients.failure.get()) {
      routeError = 'Patient not found. Select a patient from the list.';
    }
  }

  const clinic = useClinicSettings();
  const searchId = useId();
  const [adding, setAdding] = useState(false);
  const returnFocusId = useRef('');
  const [query, setQuery] = useState('');
  const [archivedOpen, setArchivedOpen] = useState(false);
  const searchField = useRef<HTMLInputElement>(null);
  // Null until the list has been shown, so there is no position to return to.
  const listScroll = useRef<number | null>(null);
  // A return to apply once more when the summaries have changed the row heights.
  const pendingReturn = useRef<{ id: string; top: number; at: number } | null>(null);
  const settleReturn = useCallback(() => {
    const pending = pendingReturn.current;
    if (!pending) return;
    pendingReturn.current = null;
    const row = document.getElementById('patient-row-' + pending.id);
    if (row) scrollBack(row, pending.top);
  }, []);
  const [dayRevisions, setDayRevisions] = useState<Record<string, number>>({});
  const clinicFailure = clinic.failure.get();
  const settings = clinic.data.get({ noproxy: true });
  const timezone = settings?.timezone;
  const now = useDisplayClock(timezone ?? 'UTC');
  const today = timezone ? clinicDate(timezone, new Date(now)) : '';
  const clinicStatus = clinicFailure ? 'Clinic settings unavailable' : 'Loading clinic settings…';

  const returningArchived = Boolean(rows.find((patient) => patient.id === returnFocusId.current)?.archivedAt);
  // An archived patient's row can only take focus once its section is open.
  if (!patientId && returningArchived && !archivedOpen) setArchivedOpen(true);

  const summariesDue = Boolean(today) && rows.some((patient) => !patient.archivedAt);
  useLayoutEffect(() => {
    if (patientId) {
      returnFocusId.current = patientId;
      setAdding(false);
      return;
    }
    const id = returnFocusId.current;
    returnFocusId.current = '';
    if (id) {
      const row = document.getElementById('patient-row-' + id);
      const top = listScroll.current;
      // The search can hide the row, such as after a rename.
      if (!row || row.closest('[hidden]')) searchField.current?.focus();
      else if (top === null) row.focus();
      else {
        scrollBack(row, top);
        row.focus({ preventScroll: true });
        if (summariesDue) pendingReturn.current = { id, top, at: window.scrollY };
      }
    }
    listScroll.current = window.scrollY;
    // Listens only while the list shows, so opening a patient can't overwrite the position.
    const remember = () => {
      listScroll.current = window.scrollY;
      if (pendingReturn.current && window.scrollY !== pendingReturn.current.at) pendingReturn.current = null;
    };
    window.addEventListener('scroll', remember, { passive: true });
    return () => {
      window.removeEventListener('scroll', remember);
      pendingReturn.current = null;
    };
  }, [patientId, summariesDue]);

  function search(value: string) {
    pendingReturn.current = null;
    setQuery(value);
    setArchivedOpen(Boolean(value.trim()));
  }
  function clearSearch() {
    search('');
    searchField.current?.focus();
  }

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

  const addPatient = <button type="button" className="primary patient-add"
    disabled={patients.loading.get() || !!patients.failure.get() || adding}
    onClick={() => setAdding(true)}>Add patient</button>;

  return (
    <div className="patients-directory">
      <div className="page-heading">
        <h1>Patients</h1>
        {addPatient}
      </div>
      {adding && <PatientForm reload={patients.retry} onSaved={(patient) => {
        saved(patient);
        setAdding(false);
        search('');
        void navigate(patientUrl(patient.id, 'Schedule'));
      }} onCancel={() => setAdding(false)} />}
      {patientError}
      {patients.loading.get() && rows.length === 0 && <p role="status">Loading patients…</p>}
      {!patients.loading.get() && !patients.failure.get() && rows.length === 0 && <p className="card muted">No patients yet.</p>}
      {rows.length > 0 && <>
        {clinicNotice}
        <section className="card patient-list">
          <div className="patient-list-heading">
            {today ? <div>
              <h2>Today, <time dateTime={today}>{new Intl.DateTimeFormat('en-US', {
                dateStyle: 'long', timeZone: timezone,
              }).format(now)}</time></h2>
              <span className="patient-active-count">{rows.filter((patient) => !patient.archivedAt).length} active</span>
            </div> : <h2>Patient directory</h2>}
            <div className="patient-search" role="search">
              <label htmlFor={searchId}>Find a patient</label>
              <span>
                <input id={searchId} ref={searchField} type="search" placeholder="Name or username" autoComplete="off"
                  value={query} onChange={(event) => search(event.target.value)} />
                {query && <button type="button" onClick={clearSearch}>Clear</button>}
              </span>
            </div>
          </div>
          <PatientRows rows={rows} today={today} timezone={timezone ?? 'UTC'} clinicStatus={clinicStatus} dayRevisions={dayRevisions} now={now}
            term={query.trim().toLowerCase()} query={query} archivedOpen={archivedOpen} onArchivedToggle={setArchivedOpen}
            onClear={clearSearch} onSettled={settleReturn} />
        </section>
      </>}
    </div>
  );
}
