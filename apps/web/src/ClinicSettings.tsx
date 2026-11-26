import { useHookstate } from '@hookstate/core';
import type { ClinicSettings as Settings } from '@medspread/contracts';
import type { FormEvent } from 'react';
import { apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { TimeField } from './time';

export function ClinicSettings() {
  const resource = useResource<Settings | null>('/clinic-settings', null);
  const status = useHookstate({ saving: false, saved: false, failure: '' });
  const loadError = resource.failure.get();
  const settings = resource.data.get({ noproxy: true });
  const saveError = status.failure.get();
  const timezones = new Set(Intl.supportedValuesOf?.('timeZone') ?? ['America/Los_Angeles']);
  timezones.add('UTC');
  if (settings?.timezone) timezones.add(settings.timezone);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.saving.get()) return;
    const data = new FormData(event.currentTarget);
    const input: Settings = {
      timezone: String(data.get('timezone')),
      medicationWindow: { start: String(data.get('windowStart')), end: String(data.get('windowEnd')) },
    };
    status.set({ saving: true, saved: false, failure: '' });
    try {
      resource.data.set(await apiRequest<Settings>('/clinic-settings', jsonRequest('PUT', input)));
      status.saved.set(true);
    } catch (error) {
      status.failure.set(errorMessage(error));
    } finally {
      status.saving.set(false);
    }
  }

  return (
    <>
      <h1>Clinic settings</h1>
      {resource.loading.get() ? <p role="status">Loading clinic settings…</p> : loadError ? (
        <LoadError message={loadError} retry={resource.retry} />
      ) : (
        <form className="card editor" onSubmit={save} onChange={() => status.saved.set(false)}>
          <fieldset disabled={status.saving.get()}>
            {!settings && <p className="muted">Set the clinic timezone and medication window to configure the clinic.</p>}
            <div className="fields">
              <div className="wide">
                <label className="max-w-[28rem]">
                  IANA timezone
                  <input name="timezone" list="timezones" defaultValue={settings?.timezone ?? 'America/Los_Angeles'} required aria-describedby="timezone-help" />
                  <datalist id="timezones">
                    {[...timezones].map(timezone => <option key={timezone} value={timezone} />)}
                  </datalist>
                </label>
                <p className="muted" id="timezone-help">Type a timezone or choose a suggestion, such as America/Los_Angeles or UTC.</p>
              </div>
              <TimeField label="Medication window start" name="windowStart" defaultValue={settings?.medicationWindow.start ?? '06:00'} required />
              <TimeField label="Medication window end" name="windowEnd" defaultValue={settings?.medicationWindow.end ?? '22:00'} required />
            </div>
            {saveError && <p className="error" role="alert">{saveError}</p>}
            <div className="actions">
              <button className="primary" type="submit">Save clinic settings</button>
              {status.saved.get() && <span role="status">Settings saved.</span>}
            </div>
          </fieldset>
        </form>
      )}
    </>
  );
}
