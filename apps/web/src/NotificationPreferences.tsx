import { useState } from 'react';
import { apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import type { useNativeNotifications } from './native-notifications';

type Preferences = { scheduledDoses: boolean; upcomingGroups: boolean; closing: boolean };
const path = '/me/notifications/preferences';
const sections = [
  {
    id: 'medication-reminders',
    title: 'Medication Reminders',
    rows: [
      ['scheduledDoses', 'Scheduled doses', '10 minutes before and at the scheduled time'],
      ['closing', 'Window closing', '15 minutes before the window closes'],
    ],
  },
  {
    id: 'group-reminders',
    title: 'Group Reminders',
    rows: [['upcomingGroups', 'Upcoming groups', '10 minutes before group starts']],
  },
] as const;

export function NotificationPreferences({ device }: { device: ReturnType<typeof useNativeNotifications> }) {
  const preferences = useResource<Preferences | null>(path, null);
  const settings = preferences.data.get({ noproxy: true });
  const failure = preferences.failure.get();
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

  return <>
    {failure ? <LoadError message={failure} retry={preferences.retry} />
      : !settings || preferences.loading.get() ? <p role="status">Loading notification preferences…</p>
        : sections.map(({ id, title, rows }) => <section key={id} className="card" aria-labelledby={id}>
          <h2 id={id}>{title}</h2>
          {rows.map(([key, label, subtitle]) => <label key={key} className="flex min-h-[48px] cursor-pointer items-center gap-3 py-1">
            <input type="checkbox" className="size-[18px] min-h-0 shrink-0 p-0" checked={settings[key]} disabled={saving}
              aria-labelledby={`reminder-${key}-label`} aria-describedby={`reminder-${key}-subtitle`}
              onChange={(event) => void save({ ...settings, [key]: event.currentTarget.checked })} />
            <span>
              <span className="block" id={`reminder-${key}-label`}>{label}</span>
              <span className="muted block text-[0.875em] font-normal" id={`reminder-${key}-subtitle`}>{subtitle}</span>
            </span>
          </label>)}
        </section>)}
    {saveError && <p className="error" role="alert">{saveError}</p>}
    {device && <>
      <div aria-live="polite">
        {device.status === 'checking' && <p>Checking notification availability…</p>}
        {device.status === 'registering' && <p>Enabling notifications…</p>}
        {device.status === 'enabled' && <p>Notifications are enabled on this device.</p>}
        {device.status === 'blocked' && <p>Allow Medspread notifications in Android settings, then return to this screen.</p>}
        {device.status === 'unavailable' && <p>This app build does not have push notifications configured.</p>}
        {device.status === 'failed' && <p className="error">Could not enable notifications. Try again.</p>}
      </div>
      {(device.status === 'idle' || device.status === 'failed' || device.status === 'blocked') &&
        <div><button type="button" onClick={device.enable}>Enable notifications on this device</button></div>}
    </>}
  </>;
}
