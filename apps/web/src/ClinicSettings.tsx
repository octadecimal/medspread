import { useHookstate } from '@hookstate/core';
import type { ClinicSettings as Settings } from '@medspread/contracts';
import { memo, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { DebugNotifications } from './DebugNotifications';
import { TextSizePreferences } from './TextSizePreferences';
import { TimeField } from './time';

const TimezoneOptions = memo(function TimezoneOptions({ timezone }: { timezone: string }) {
  const timezones = new Set(Intl.supportedValuesOf?.('timeZone') ?? ['America/Los_Angeles']);
  timezones.add('UTC');
  if (timezone) timezones.add(timezone);
  return <datalist id="timezones">
    {[...timezones].map((value) => <option key={value} value={value} />)}
  </datalist>;
});

export function ClinicSettings({ showDebug, showDebugNotifications, onDatabaseReset, children }: {
  showDebug: boolean; showDebugNotifications: boolean; onDatabaseReset: () => void; children?: ReactNode;
}) {
  const resource = useResource<Settings | null>('/clinic-settings', null);
  const status = useHookstate({ saving: false, saved: false, stale: false, failure: '' });
  const debug = useHookstate({ busy: false, message: '', failure: '' });
  const loadError = resource.failure.get();
  const settings = resource.data.get({ noproxy: true });
  const saveError = status.failure.get();
  const controlsDisabled = status.saving.get() || debug.busy.get();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || status.saving.get() || status.stale.get() || debug.busy.get()) return;
    const data = new FormData(event.currentTarget);
    const input: Settings = {
      timezone: String(data.get('timezone')),
      medicationWindow: { start: String(data.get('windowStart')), end: String(data.get('windowEnd')) },
    };
    status.set({ saving: true, saved: false, stale: false, failure: '' });
    try {
      resource.data.set(await apiRequest<Settings>('/clinic-settings', jsonRequest('PUT', { ...input, expected: settings })));
      status.saved.set(true);
    } catch (error) {
      status.merge({ failure: errorMessage(error), stale: error instanceof ApiError && error.code === 'record-changed' });
    } finally {
      status.saving.set(false);
    }
  }

  async function runDebug(path: string, method: 'POST' | 'DELETE', message = '') {
    if (debug.busy.get() || status.saving.get()) return;
    if (method === 'DELETE' && !window.confirm(
      'Permanently delete all data in the development database? This includes medications, events, patients, schedules, dose and administration history, staff members, and requests. Clinic settings and test staff accounts will be restored. You will be signed out.',
    )) return;
    debug.merge({ busy: true, message: '', failure: '' });
    try {
      await apiRequest<void>('/debug/' + path, { method });
      if (method === 'DELETE') onDatabaseReset();
      else debug.message.set(message);
    } catch (error) {
      debug.failure.set(errorMessage(error));
    } finally {
      debug.busy.set(false);
    }
  }

  return (
    <>
      <div className="page-heading">
        <h1>Clinic settings</h1>
        <Link className="nav-link" to="/settings/staff">Staff directory</Link>
      </div>
      <TextSizePreferences />
      {loadError ? (
        <LoadError message={loadError} retry={resource.retry} />
      ) : !settings || resource.loading.get() ? <p role="status">Loading clinic settings…</p> : (
        <form className="card editor" onSubmit={save} onChange={() => status.saved.set(false)}>
          <fieldset disabled={controlsDisabled}>
            <div className="fields">
              <div className="wide">
                <label className="max-w-[28rem]">
                  IANA timezone
                  <input name="timezone" list="timezones" defaultValue={settings.timezone} required aria-describedby="timezone-help" />
                  <TimezoneOptions timezone={settings.timezone} />
                </label>
                <p className="muted" id="timezone-help">Type a timezone or choose a suggestion, such as America/Los_Angeles or UTC.</p>
              </div>
              <TimeField label="Medication window start" name="windowStart" defaultValue={settings.medicationWindow.start} required />
              <TimeField label="Medication window end" name="windowEnd" defaultValue={settings.medicationWindow.end} required />
            </div>
            {saveError && <p className="error" role="alert">{saveError}</p>}
            <div className="actions">
              <button className="primary" type="submit" disabled={status.stale.get()}>Save clinic settings</button>
              {status.stale.get() && <button type="button" onClick={() => {
                status.set({ saving: false, saved: false, stale: false, failure: '' });
                resource.retry();
              }}>Discard draft and reload</button>}
              {status.saved.get() && <span role="status">Settings saved.</span>}
            </div>
          </fieldset>
        </form>
      )}
      {children}
      {showDebug && <section className="card" aria-labelledby="debug-heading">
        <h2 id="debug-heading">Debug</h2>
        <fieldset className="mt-2 divide-y divide-slate-200" disabled={controlsDisabled}>
          <div role="group" aria-labelledby="debug-patient-seeds" className="grid gap-2 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <h3 id="debug-patient-seeds" className="font-semibold">Patient seeds</h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void runDebug('seed-patient', 'POST', 'Test patient and today’s day plan are ready.')}>Seed patient</button>
              <button type="button" onClick={() => void runDebug('seed-dylan-heyes', 'POST', 'Dylan Heyes is ready.')}>Seed Dylan Heyes</button>
              <button type="button" onClick={() => void runDebug('seed-austin-rob-chad', 'POST', 'Austin, Rob, and Chad are ready.')}>Seed Austin, Rob, and Chad</button>
            </div>
          </div>
          <div role="group" aria-labelledby="debug-scenarios" className="grid gap-2 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <h3 id="debug-scenarios" className="font-semibold">Demo scenarios</h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void runDebug('seed-demo-clinic', 'POST', 'Demo clinic is ready for today.')}>Seed demo clinic</button>
              <button type="button" onClick={() => void runDebug('seed-overnight-handoff', 'POST', 'Overnight handoff is ready.')}>Seed overnight handoff</button>
            </div>
          </div>
          <div role="group" aria-labelledby="debug-catalog" className="grid gap-2 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <h3 id="debug-catalog" className="font-semibold">Catalog and staff</h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void runDebug('seed-medications', 'POST', 'Medications seeded.')}>Seed medications</button>
              <button type="button" onClick={() => void runDebug('seed-meetings', 'POST', 'Events seeded.')}>Seed events</button>
              <button type="button" onClick={() => void runDebug('seed-staff', 'POST', 'Test staff accounts are ready.')}>Seed staff</button>
            </div>
          </div>
        </fieldset>
        {debug.failure.get() && <p className="error" role="alert">{debug.failure.get()}</p>}
        {debug.message.get() && <p role="status">{debug.message.get()}</p>}
        {showDebugNotifications && <DebugNotifications disabled={controlsDisabled} />}
        <div className="mt-3 border-t border-slate-200 pt-3">
          <button type="button" className="text-red-800" disabled={controlsDisabled} onClick={() => void runDebug('database', 'DELETE')}>Drop database</button>
        </div>
      </section>}
    </>
  );
}
