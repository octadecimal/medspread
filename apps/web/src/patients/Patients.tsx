import { useState, type FormEvent } from 'react';
import type { ClinicSettings, Patient } from '@medspread/contracts';
import { LoadError, useResource } from '../catalog/resource';
import { DayWorkspace, readWindow, WindowFields } from '../days/day-settings';
import { clinicDate, useRecordWrite } from '../days/day-store';
import { PatientTabs, type PatientTab } from './patient-tabs';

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
    const data = new FormData(event.currentTarget);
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
    if (saved) onSaved(saved);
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

function PatientDetails({ patient, reload, onSaved }: {
  patient: Patient;
  reload: () => void;
  onSaved: (patient: Patient) => void;
}) {
  const clinic = useResource<ClinicSettings | null>('/clinic-settings', null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [active, setActive] = useState<PatientTab>('Schedule');
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const write = useRecordWrite(reload);
  const settings = clinic.data.get({ noproxy: true });
  const date = selectedDate ?? (settings ? clinicDate(settings.timezone) : '');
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
    <div className="card patient-day-header">
      <div>
        <h2 className="patient-heading">{patient.name}</h2>
        {settings && <p className="muted">{settings.timezone}</p>}
        {patient.archivedAt && <p className="muted">Archived</p>}
      </div>
      <label>Patient day<input type="date" value={date} onChange={(event) => setSelectedDate(event.target.value)} /></label>
    </div>
    <PatientTabs active={active} select={setActive} />
    <DayWorkspace key={date} patient={patient} date={date} active={active} canCreate={Boolean(settings)}
      clinicMessage={clinicMessage} patientSettings={defaults} onPatientChanged={reload} />
  </>;
}

export function Patients() {
  const patients = useResource<Patient[]>('/patients', []);
  const [selectedId, setSelectedId] = useState('');
  const [adding, setAdding] = useState(false);
  const rows = patients.data.get({ noproxy: true });
  const selected = rows.find((patient) => patient.id === selectedId);
  function saved(patient: Patient) {
    patients.data.set((current) => [...current.filter((row) => row.id !== patient.id), patient]
      .sort((a, b) => a.name.localeCompare(b.name)));
    setSelectedId(patient.id);
    setAdding(false);
  }
  return (
    <>
      <div className="page-heading">
        <h1>Patients</h1>
        <button type="button" className="primary" disabled={patients.loading.get() || !!patients.failure.get() || adding}
          onClick={() => setAdding(true)}>Add patient</button>
      </div>
      {adding && <PatientForm reload={patients.retry} onSaved={saved} onCancel={() => setAdding(false)} />}
      {patients.failure.get() && <LoadError message={patients.failure.get()} retry={patients.retry} />}
      {patients.loading.get() && rows.length === 0 && <p role="status">Loading patients…</p>}
      {!patients.loading.get() && !patients.failure.get() && rows.length === 0 && <p className="card muted">No patients yet.</p>}
      {rows.length > 0 && <ul className="card patient-list" aria-label="Patients">
        {rows.map((row) => <li key={row.id}>
          <button type="button" aria-pressed={selectedId === row.id} onClick={() => setSelectedId(row.id)}>
            {row.name}{row.archivedAt ? ' (archived)' : ''}
          </button>
        </li>)}
      </ul>}
      {selected && <PatientDetails key={selected.id} patient={selected} reload={patients.retry} onSaved={saved} />}
    </>
  );
}
