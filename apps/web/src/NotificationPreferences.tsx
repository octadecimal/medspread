import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { isAndroidApp, type DeviceStatus } from './native-notifications';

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

export function useNotificationPreferences(open: boolean) {
  const [visited, setVisited] = useState(open);
  if (open && !visited) setVisited(true);
  const preferences = useResource<Preferences | null>(path, null, visited);
  const settings = preferences.data.get({ noproxy: true });
  const failure = preferences.failure.get();
  const [optimistic, setOptimistic] = useState<Preferences>();
  const [saveError, setSaveError] = useState('');
  const queued = useRef<Partial<Preferences>>();
  const wasOpen = useRef(open);
  const { retry } = preferences;
  useEffect(() => {
    if (open && !wasOpen.current && visited && !queued.current && (settings || failure)) retry();
    wasOpen.current = open;
  }, [failure, open, retry, settings, visited]);
  const controller = useRef<AbortController>();
  useLayoutEffect(() => {
    const active = new AbortController();
    controller.current = active;
    return () => active.abort();
  }, []);

  async function save(key: keyof Preferences, checked: boolean) {
    const signal = controller.current?.signal;
    if (!settings || !signal || signal.aborted) return;
    const alreadySaving = queued.current !== undefined;
    queued.current = { ...queued.current, [key]: checked };
    setOptimistic((current) => ({ ...current ?? settings, [key]: checked }));
    if (alreadySaving) return;
    setSaveError('');
    let confirmed = settings;
    while (Object.keys(queued.current).length) {
      const patch = queued.current;
      queued.current = {};
      try {
        // shortcut: the existing API replaces all preferences, use field updates if concurrent tabs must merge writes.
        confirmed = await apiRequest<Preferences>(path, { ...jsonRequest('PUT', { ...confirmed, ...patch }), signal }, 10_000);
        if (signal.aborted) return;
        preferences.data.set(confirmed);
      } catch (error) {
        if (signal.aborted || error instanceof DOMException && error.name === 'AbortError') return;
        setSaveError(errorMessage(error));
      }
      setOptimistic({ ...confirmed, ...queued.current });
    }
    queued.current = undefined;
    setOptimistic(undefined);
  }

  return { settings: optimistic ?? settings, failure, loading: preferences.loading.get(),
    retry: preferences.retry, saving: optimistic !== undefined, save, saveError };
}

export function NotificationPreferences({ preferences }: { preferences: ReturnType<typeof useNotificationPreferences> }) {
  const { settings, failure, loading, saving, save, saveError, retry } = preferences;
  return <>
    {failure ? <LoadError message={failure} retry={retry} />
      : !settings || loading ? <p role="status">Loading notification preferences…</p>
        : sections.map(({ id, title, rows }) => <section key={id} className="card account-card" aria-labelledby={id}>
          <h2 id={id}>{title}</h2>
          <div className="account-options">{rows.map(([key, label, subtitle]) => <label key={key} className="flex min-h-[48px] cursor-pointer items-center gap-3 py-2">
            <input type="checkbox" className="size-[18px] min-h-0 shrink-0 p-0" checked={settings[key]}
              aria-labelledby={`reminder-${key}-label`} aria-describedby={`reminder-${key}-subtitle`}
              onChange={(event) => void save(key, event.currentTarget.checked)} />
            <span>
              <span className="block" id={`reminder-${key}-label`}>{label}</span>
              <span className="muted block text-[0.875em] font-normal" id={`reminder-${key}-subtitle`}>{subtitle}</span>
            </span>
          </label>)}</div>
        </section>)}
    {saving && <p role="status">Saving reminder preferences…</p>}
    {saveError && <p className="error" role="alert">{saveError}</p>}
  </>;
}

export function DeviceNotificationSettings({ device }: {
  device: { status: DeviceStatus | 'prompt' | 'permission'; enable(): void } | null;
}) {
  if (!device) return null;
  const android = isAndroidApp();
  return <section className="card account-card" aria-labelledby="push-notifications-heading">
    <h2 id="push-notifications-heading">Push notifications</h2>
    <div aria-live="polite">
      {device.status === 'checking' && <p>Checking notification availability…</p>}
      {device.status === 'permission' && <p>Choose Allow in your browser’s notification prompt. If you see a bell in the address bar, open it to allow notifications. You can also allow notifications in this site’s browser permissions.</p>}
      {device.status === 'registering' && <p>Enabling notifications…</p>}
      {device.status === 'enabled' && <p>Notifications are enabled on this device.</p>}
      {device.status === 'blocked' && <p>{android
        ? 'Allow Medspread notifications in Android settings, then return to this screen.'
        : 'Open the bell in the address bar if it appears, or allow notifications for Medspread in your browser or device settings. Then return to this screen.'}</p>}
      {device.status === 'unavailable' && <p>{android
        ? 'This app build does not have push notifications configured.'
        : 'Push notifications are unavailable here. On iPhone or iPad, open Medspread from your Home Screen.'}</p>}
      {device.status === 'failed' && <p className="error">Could not enable notifications. Try again.</p>}
    </div>
    {(device.status === 'prompt' || device.status === 'permission' || device.status === 'failed' || device.status === 'blocked') &&
      <div className="account-actions"><button className="primary" type="button" onClick={device.enable}>Enable notifications on this device</button></div>}
  </section>;
}
