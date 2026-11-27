import { useHookstate } from '@hookstate/core';
import type { ClinicSettings as Settings } from '@medspread/contracts';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { DebugNotifications } from './DebugNotifications';
import { TimeField } from './time';

export function ClinicSettings({ showDebug = false }: { showDebug?: boolean }) {
  const resource = useResource<Settings | null>('/clinic-settings', null);
  const status = useHookstate({ saving: false, saved: false, stale: false, failure: '' });
  const debug = useHookstate({ busy: false, message: '', failure: '', resets: 0 });
  const loadError = resource.failure.get();
  const settings = resource.data.get({ noproxy: true });
  const saveError = status.failure.get();
  const timezones = new Set(Intl.supportedValuesOf?.('timeZone') ?? ['America/Los_Angeles']);
  timezones.add('UTC');
  if (settings?.timezone) timezones.add(settings.timezone);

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

  async function runDebug(path: string, method: 'POST' | 'DELETE', message: string) {
    if (debug.busy.get() || status.saving.get()) return;
    if (method === 'DELETE' && !window.confirm(
      'Permanently delete all data in the development database? This includes medications, meetings, patients, schedules, dose and administration history, staff members, and requests. Clinic settings will return to their defaults.',
    )) return;
    debug.merge({ busy: true, message: '', failure: '' });
    try {
      await apiRequest<void>('/debug/' + path, { method });
      if (method === 'DELETE') {
        status.set({ saving: false, saved: false, stale: false, failure: '' });
        resource.data.set(null);
        debug.resets.set((previous) => previous + 1);
        resource.retry();
      }
      debug.message.set(message);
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
      {loadError ? (
        <LoadError message={loadError} retry={resource.retry} />
      ) : !settings || resource.loading.get() ? <p role="status">Loading clinic settings…</p> : (
        <form key={debug.resets.get()} className="card editor" onSubmit={save} onChange={() => status.saved.set(false)}>
          <fieldset disabled={status.saving.get() || debug.busy.get()}>
            <div className="fields">
              <div className="wide">
                <label className="max-w-[28rem]">
                  IANA timezone
                  <input name="timezone" list="timezones" defaultValue={settings.timezone} required aria-describedby="timezone-help" />
                  <datalist id="timezones">
                    {[...timezones].map(timezone => <option key={timezone} value={timezone} />)}
                  </datalist>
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
      {showDebug && <section className="card" aria-labelledby="debug-heading">
        <h2 id="debug-heading">Debug</h2>
        <fieldset className="actions" disabled={status.saving.get() || debug.busy.get()}>
          <button type="button" onClick={() => void runDebug('seed-medications', 'POST', 'Medications seeded.')}>Seed medications</button>
          <button type="button" onClick={() => void runDebug('seed-meetings', 'POST', 'Meetings seeded.')}>Seed meetings</button>
          <button type="button" onClick={() => void runDebug('seed-patient', 'POST', 'Test patient and today’s day plan are ready.')}>Seed patient</button>
          <button type="button" className="text-red-800" onClick={() => void runDebug('database', 'DELETE', 'Database reset.')}>Drop database</button>
        </fieldset>
        {debug.failure.get() && <p className="error" role="alert">{debug.failure.get()}</p>}
        {debug.message.get() && <p role="status">{debug.message.get()}</p>}
        <DebugNotifications key={debug.resets.get()} disabled={status.saving.get() || debug.busy.get()} />
      </section>}
    </>
  );
}
