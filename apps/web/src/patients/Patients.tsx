import { useState, type FormEvent } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import type { ClinicSettings, Patient } from '@medspread/contracts';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { LoadError, useResource } from '../catalog/resource';
import { DayWorkspace, readWindow, WindowFields } from '../days/day-settings';
import { clinicDate, useRecordWrite } from '../days/day-store';
import { RouteError } from '../RouteError';
import { patientTabs, PatientTabs, type PatientTab } from './patient-tabs';

function patientUrl(id: string, tab: PatientTab, date = '') {
  return '/patients/' + encodeURIComponent(id) + '/' + tab.toLowerCase() + (date ? '?date=' + date : '');
}

function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false;
  try {
    return Temporal.PlainDate.from(date).toString() === date;
  } catch {
    return false;
  }
}

function PatientForm({ patient, reload, onSaved, onCancel }: {
  patient?: Patient;
  reload: () => void;
  onSaved: (patient: Patient) => void;
  onCancel: () => void;
}) {
  const write = useRecordWrite(reload);
  const [original] = useState(patient);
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
    const body = { name: String(data.get('name')), medicationWindow: window.start ? window : null };
    const saved = original
      ? await write.submit<Patient>('/patients/' + original.id, 'PUT', { ...body, expectedVersion: original.version })
      : await write.submit<Patient>('/patients', 'POST', body);
    if (saved && (original || form.isConnected)) onSaved(saved);
  }
  return (
    <form className="card" onSubmit={(event) => void save(event)}>
      <h2>{patient ? 'Edit patient defaults' : 'Add patient'}</h2>
      <div className="fields">
        <label className="wide">Patient name<input name="name" defaultValue={original?.name} required /></label>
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

function PatientDetails({ patient, active, routeDate, missingTab, reload, onSaved }: {
  patient: Patient;
  active: PatientTab;
  routeDate: string | null;
  missingTab: boolean;
  reload: () => void;
  onSaved: (patient: Patient) => void;
}) {
  const clinic = useResource<ClinicSettings | null>('/clinic-settings', null);
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const write = useRecordWrite(reload);
  const settings = clinic.data.get({ noproxy: true });
  const date = routeDate ?? (settings ? clinicDate(settings.timezone) : '');
  const clinicMessage = clinic.failure.get() ? <LoadError message={clinic.failure.get()} retry={clinic.retry} />
    : clinic.loading.get() ? <p role="status">Loading clinic settings...</p>
      : !settings && <p className="card muted">Set the clinic timezone and medication window in the main Settings to create a patient day.</p>;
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
            <button type="button" disabled={write.busy} onClick={async () => {
              const saved = await write.submit<Patient>('/patients/' + patient.id + '/archive', 'POST', { expectedVersion: patient.version });
              if (saved) { onSaved(saved); setArchiving(false); }
            }}>Confirm archive</button>
            <button type="button" disabled={write.busy} onClick={() => setArchiving(false)}>Cancel</button>
          </div>
          {write.failure && <p role="alert" className="error">{write.failure}</p>}
        </div>
      )}
  </>;
  return <>
    {date && (missingTab || routeDate === null) && <Navigate to={patientUrl(patient.id, active, date)} replace />}
    <div className="card patient-day-header">
      <div>
        <h2 className="patient-heading">{patient.name}</h2>
        {settings && <p className="muted">{settings.timezone}</p>}
        {patient.archivedAt && <p className="muted">Archived</p>}
      </div>
      <label>Patient day<input type="date" value={date} onChange={(event) => {
        const next = event.target.value;
        if (next !== date && validDate(next)) void navigate(patientUrl(patient.id, active, next));
      }} /></label>
    </div>
    <PatientTabs active={active} select={(next) => {
      if (next !== active) void navigate(patientUrl(patient.id, next, date));
    }} />
    <DayWorkspace key={date} patient={patient} date={date} active={active} canCreate={Boolean(settings)}
      clinicMessage={clinicMessage} patientSettings={defaults} onPatientChanged={reload} />
  </>;
}

export function Patients() {
  const { patientId, tab } = useParams();
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const patients = useResource<Patient[]>('/patients', []);
  const [adding, setAdding] = useState(false);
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

  function updatePatient(patient: Patient) {
    patients.data.set((current) => [...current.filter((row) => row.id !== patient.id), patient]
      .sort((a, b) => a.name.localeCompare(b.name)));
  }
  return (
    <>
      <div className="page-heading">
        <h1>Patients</h1>
        <button type="button" className="primary" disabled={patients.loading.get() || !!patients.failure.get() || !!routeError || adding}
          onClick={() => setAdding(true)}>Add patient</button>
      </div>
      {adding && !routeError && <PatientForm reload={patients.retry} onSaved={(patient) => {
        updatePatient(patient);
        setAdding(false);
        void navigate(patientUrl(patient.id, 'Schedule'));
      }} onCancel={() => setAdding(false)} />}
      {patients.failure.get() && <LoadError message={patients.failure.get()} retry={patients.retry} />}
      {patients.loading.get() && rows.length === 0 && <p role="status">Loading patients…</p>}
      {!patients.loading.get() && !patients.failure.get() && rows.length === 0 && <p className="card muted">No patients yet.</p>}
      {rows.length > 0 && <ul className="card patient-list" aria-label="Patients">
        {rows.map((row) => <li key={row.id}>
          <Link className="nav-link" aria-current={patientId === row.id ? 'true' : undefined}
            to={patientUrl(row.id, 'Schedule')}>
            {row.name}{row.archivedAt ? ' (archived)' : ''}
          </Link>
        </li>)}
      </ul>}
      {routeError ? <RouteError message={routeError} />
        : selected && active && <PatientDetails key={selected.id} patient={selected} active={active}
          routeDate={routeDate} missingTab={!tab} reload={patients.retry} onSaved={updatePatient} />}
    </>
  );
}
