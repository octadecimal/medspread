import { useState } from 'react';
import { apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { useNativeNotifications } from './native-notifications';

type Preferences = { upcoming: boolean; closing: boolean };
const path = '/me/notifications';

export function NotificationPreferences({ username, openDay }: { username: string; openDay: () => void }) {
  const preferences = useResource<Preferences | null>(path, null);
  const settings = preferences.data.get({ noproxy: true });
  const failure = preferences.failure.get();
  const device = useNativeNotifications(username, openDay);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  async function save(updated: Preferences) {
    setSaving(true);
    setSaveError('');
    try {
      preferences.data.set(await apiRequest<Preferences>(path, jsonRequest('PUT', updated), 10_000));
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return <section className="card grid gap-2" aria-labelledby="notification-heading">
    <h2 id="notification-heading">Notifications</h2>
    {failure ? <LoadError message={failure} retry={preferences.retry} />
      : !settings || preferences.loading.get() ? <p role="status">Loading notification preferences…</p>
        : <fieldset disabled={saving} className="grid gap-1" aria-label="Reminder preferences">
          <label className="flex min-h-9 items-center gap-2">
            <input type="checkbox" className="size-4 min-h-0" checked={settings.upcoming}
              onChange={(event) => void save({ ...settings, upcoming: event.currentTarget.checked })} />
            <span>Medication reminders <span className="muted">(10 minutes before and at the scheduled time)</span> and group reminders <span className="muted">(10 minutes before)</span></span>
          </label>
          <label className="flex min-h-9 items-center gap-2">
            <input type="checkbox" className="size-4 min-h-0" checked={settings.closing}
              onChange={(event) => void save({ ...settings, closing: event.currentTarget.checked })} />
            <span>Medication window closing reminder <span className="muted">(15 minutes before)</span></span>
          </label>
        </fieldset>}
    {saveError && <p className="error" role="alert">{saveError}</p>}
    <div aria-live="polite">
      {device.status === 'checking' && <p>Checking notification availability…</p>}
      {device.status === 'registering' && <p>Enabling notifications…</p>}
      {device.status === 'enabled' && <p>Notifications are enabled on this device.</p>}
      {device.status === 'blocked' && <p>Allow Medspread notifications in Android settings, then return to My Day.</p>}
      {device.status === 'unavailable' && <p>This app build does not have push notifications configured.</p>}
      {device.status === 'failed' && <p className="error">Could not enable notifications. Try again.</p>}
    </div>
    {(device.status === 'idle' || device.status === 'failed' || device.status === 'blocked') &&
      <div><button type="button" onClick={device.enable}>Enable notifications on this device</button></div>}
  </section>;
}
