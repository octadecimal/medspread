import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { stubSignedInFetch } from './staff-test-fetch';
import { Capacitor } from '@capacitor/core';
import { PushNotifications, type ActionPerformed, type Token } from '@capacitor/push-notifications';

vi.mock('@capacitor/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@capacitor/core')>(),
  Capacitor: { getPlatform: vi.fn(() => 'web'), isPluginAvailable: vi.fn(() => false) },
  registerPlugin: vi.fn(() => ({ check: async () => ({ available: true, enabled: true }) })),
}));

vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    addListener: vi.fn(),
    checkPermissions: vi.fn(),
    requestPermissions: vi.fn(),
    register: vi.fn(),
    removeAllDeliveredNotifications: vi.fn(),
  },
}));

const disabledReminders = { scheduledDoses: false, upcomingGroups: false, closing: false };

function renderPatient(fetch: typeof globalThis.fetch, path = '/') {
  vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
  vi.stubGlobal('fetch', fetch);
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  localStorage.clear();
});

it('lets a web patient change reminder preferences in Settings', async () => {
  vi.mocked(Capacitor.getPlatform).mockReturnValue('web');
  let reminders = { ...disabledReminders };
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    switch (path) {
      case '/api/auth/session': return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
      case '/api/me/day': return Response.json({ date: '2026-11-27', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
      case '/api/me/notifications/preferences':
        if (options?.method === 'PUT') reminders = JSON.parse(String(options.body));
        return Response.json(reminders);
      default: return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter><App /></MemoryRouter>);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'My Day' });
  expect(screen.queryByRole('region', { name: 'Medication Reminders' })).toBeNull();
  const settings = screen.getByRole('link', { name: 'Settings' });
  expect(settings.getAttribute('href')).toBe('/settings');
  await user.click(settings);
  await screen.findByRole('heading', { name: 'Settings', level: 1 });
  expect(settings.getAttribute('aria-current')).toBe('page');
  const medication = within(await screen.findByRole('region', { name: 'Medication Reminders' }));
  const groups = within(screen.getByRole('region', { name: 'Group Reminders' }));
  const doses = medication.getByRole<HTMLInputElement>('checkbox', { name: 'Scheduled doses' });
  const reminder = medication.getByRole<HTMLInputElement>('checkbox', { name: 'Window closing' });
  const upcoming = groups.getByRole<HTMLInputElement>('checkbox', { name: 'Upcoming groups' });
  await user.click(groups.getByText('10 minutes before group starts'));
  await waitFor(() => expect(upcoming.checked).toBe(true));
  expect(doses.checked).toBe(false);
  await user.click(medication.getByText('15 minutes before the window closes'));
  await waitFor(() => expect(reminder.checked).toBe(true));
  expect(reminders).toEqual({ scheduledDoses: false, upcomingGroups: true, closing: true });
  expect(screen.queryByRole('button', { name: /enable notifications on this device/i })).toBeNull();
  expect(PushNotifications.addListener).not.toHaveBeenCalled();
});

it('keeps push unavailable on switchable Android builds', async () => {
  vi.mocked(Capacitor.isPluginAvailable).mockImplementation((name) => name === 'DevelopmentServer');
  renderPatient(vi.fn<typeof fetch>(async (path) => path === '/api/auth/session'
    ? Response.json({ name: 'Alex', username: 'alex', role: 'patient' })
    : Response.json(disabledReminders)), '/settings');
  await screen.findByText('This app build does not have push notifications configured.');
  expect(PushNotifications.addListener).not.toHaveBeenCalled();
  expect(PushNotifications.register).not.toHaveBeenCalled();
});

it.each(['/settings/', '/Settings'])('loads reminder preferences directly at %s', async (path) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
    if (url === '/api/auth/session') return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
    if (url === '/api/runtime-config') return Response.json({});
    expect(url).toBe('/api/me/notifications/preferences');
    return Response.json(disabledReminders);
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
  expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Scheduled doses' })).checked).toBe(false);
});

it.each([false, true])('queues subsequent reminder edits when the first save fails=%s', async (fails) => {
  let resolveFirst!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
  const changes: (typeof disabledReminders)[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
    if (options?.method !== 'PUT') return Response.json(disabledReminders);
    const value = JSON.parse(String(options.body));
    changes.push(value);
    return changes.length === 1 ? first : Response.json(value);
  }));
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const doses = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Scheduled doses' });
  const groups = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Upcoming groups' });
  await userEvent.click(doses);
  await userEvent.click(groups);
  expect(doses.checked).toBe(true);
  expect(groups.checked).toBe(true);
  expect(changes).toEqual([{ ...disabledReminders, scheduledDoses: true }]);
  await act(async () => resolveFirst(fails
    ? Response.json({ message: 'Save rejected.' }, { status: 409 })
    : Response.json(changes[0])));
  expect(changes).toEqual([
    { ...disabledReminders, scheduledDoses: true },
    { ...disabledReminders, scheduledDoses: !fails, upcomingGroups: true },
  ]);
  expect(doses.checked).toBe(!fails);
  expect(groups.checked).toBe(true);
  expect(screen.queryByRole('alert')?.textContent).toBe(fails ? 'Save rejected.' : undefined);
});

it.each([false, true])('isolates a pending reminder queue when leaving Settings (account changes=%s)', async (switchAccount) => {
  let resolveFirst!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
  let verifyAccount!: (response: Response) => void;
  const check = new Promise<Response>((resolve) => { verifyAccount = resolve; });
  const patient = { name: 'Alex', username: 'alex', role: 'patient' };
  let reads = 0;
  let accountReads = 0;
  let saved = disabledReminders;
  const writes: (typeof disabledReminders)[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return ++accountReads === 1 ? Response.json(patient) : check;
    if (path === '/api/me/requests') return Response.json([]);
    expect(path).toBe('/api/me/notifications/preferences');
    if (options?.method === 'PUT') {
      saved = JSON.parse(String(options.body));
      writes.push(saved);
      if (writes.length === 1) return first;
    } else {
      reads++;
    }
    return Response.json(saved);
  }));
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Scheduled doses' }));
  await userEvent.click(screen.getByRole('checkbox', { name: 'Upcoming groups' }));
  if (switchAccount) {
    fireEvent(window, new StorageEvent('storage', { key: 'medspread:session-changed', newValue: 'changed' }));
    await act(async () => resolveFirst(Response.json(saved)));
    expect(writes).toHaveLength(1);
    saved = disabledReminders;
    await act(async () => verifyAccount(Response.json({ ...patient, name: 'Blair', username: 'blair' })));
    expect(writes).toHaveLength(1);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Upcoming groups' }).checked).toBe(false);
  } else {
    await userEvent.click(screen.getByRole('link', { name: 'Requests' }));
    await act(async () => resolveFirst(Response.json(saved)));
    expect(writes).toEqual([
      { ...disabledReminders, scheduledDoses: true },
      { ...disabledReminders, scheduledDoses: true, upcomingGroups: true },
    ]);
    saved = { ...saved, closing: true };
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Window closing' }).checked).toBe(true));
    expect(reads).toBe(2);
  }
});

it.each(['sign out', 'session expiry', 'a lost registration response'])('keeps Android notifications scoped to the active account after %s', async (exit) => {
  const callbacks = new Map<string, (event: never) => void>();
  vi.mocked(PushNotifications.addListener).mockImplementation(async (name, callback) => {
    callbacks.set(name, callback);
    return { remove: async () => { callbacks.delete(name); } };
  });
  vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'prompt' });
  vi.mocked(PushNotifications.requestPermissions).mockResolvedValue({ receive: 'granted' });
  vi.mocked(PushNotifications.register).mockImplementation(async () => {
    callbacks.get('registration')?.({ value: 'android-token' } as Token as never);
  });
  const patient = { name: 'Alex', username: 'alex', role: 'patient' };
  const second = { name: 'Blair', username: 'blair', role: 'patient' };
  const lostResponse = exit === 'a lost registration response';
  const nextAccount = lostResponse ? patient : second;
  let settings = { ...disabledReminders };
  let expired = false;
  let switched = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    switch (path) {
      case '/api/auth/session': return Response.json(expired ? null : patient);
      case '/api/auth/accounts': return Response.json([patient, second]);
      case '/api/auth/login':
        switched = !lostResponse;
        return Response.json(nextAccount);
      case '/api/auth/logout': return new Response(null, { status: 204 });
      case '/api/me/notifications/device':
        if (lostResponse) throw new TypeError('Connection lost while reading the registration response');
        return new Response(null, { status: 204 });
      case '/api/me/notifications/preferences':
        if (switched) return Response.json(disabledReminders);
        if (options?.method === 'PUT') settings = JSON.parse(String(options.body));
        return Response.json(settings);
      case '/api/me/day': return Response.json({ date: '2026-11-27', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
      default: return new Response(null, { status: 404 });
    }
  });
  renderPatient(fetch);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'My Day' });
  expect(screen.queryByRole('region', { name: 'Medication Reminders' })).toBeNull();
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  await screen.findByText(lostResponse ? /Could not enable notifications/ : 'Notifications are enabled on this device.');
  expect(PushNotifications.requestPermissions).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api/me/notifications/device', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ token: 'android-token', username: 'alex' }),
  }));
  await user.click(screen.getByRole('checkbox', { name: 'Scheduled doses' }));
  await waitFor(() => expect(settings).toEqual({ ...disabledReminders, scheduledDoses: true }));
  await user.click(screen.getByRole('link', { name: 'My Day' }));
  await screen.findByText('Your schedule is not available yet.');
  const daysBeforeTap = fetch.mock.calls.filter(([path]) => path === '/api/me/day').length;
  await act(async () => callbacks.get('pushNotificationActionPerformed')?.({
    actionId: 'tap', notification: { id: '1', data: { route: 'my-day' } },
  } as ActionPerformed as never));
  expect(fetch.mock.calls.filter(([path]) => path === '/api/me/day')).toHaveLength(daysBeforeTap + 1);
  const previousRegistration = callbacks.get('registration');
  if (exit !== 'sign out') {
    expired = true;
    fireEvent(window, new Event('medspread:session-expired'));
  } else {
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
  }
  const picker = await screen.findByRole('combobox', { name: 'Account' });
  expect(callbacks.has('registration')).toBe(false);
  vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'granted' });
  await user.selectOptions(picker, nextAccount.username);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await user.click(await screen.findByRole('link', { name: 'Settings' }));
  await screen.findByText(lostResponse ? /Could not enable notifications/ : 'Notifications are enabled on this device.');
  expect(fetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
    body: JSON.stringify({ username: nextAccount.username, password: 'test', notificationDeviceToken: 'android-token' }),
  }));
  expect(PushNotifications.removeAllDeliveredNotifications).toHaveBeenCalledTimes(2);
  expect(PushNotifications.requestPermissions).toHaveBeenCalledTimes(1);
  expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Scheduled doses' })).checked).toBe(lostResponse);
  await act(async () => previousRegistration?.({ value: 'late-token' } as never));
  expect(fetch.mock.calls.filter(([path]) => path === '/api/me/notifications/device')).toHaveLength(2);
});

it('prompts on patient sign-in and respects Android denial until the patient retries in Settings', async () => {
  vi.mocked(PushNotifications.addListener).mockResolvedValue({ remove: async () => {} });
  vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'prompt' });
  vi.mocked(PushNotifications.requestPermissions).mockResolvedValue({ receive: 'prompt-with-rationale' });
  const patient = { name: 'Alex', username: 'alex', role: 'patient' };
  let signedIn = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    switch (path) {
      case '/api/auth/session': return Response.json(signedIn ? patient : null);
      case '/api/auth/accounts': return Response.json([patient]);
      case '/api/auth/login':
        signedIn = true;
        return Response.json(patient);
      case '/api/me/day': return Response.json({ date: '2026-11-27', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
      case '/api/me/notifications/preferences': return Response.json({ scheduledDoses: true, upcomingGroups: true, closing: true });
      default: return new Response(null, { status: 404 });
    }
  });
  const view = renderPatient(fetch);
  const user = userEvent.setup();
  await screen.findByRole('combobox', { name: 'Account' });
  expect(PushNotifications.requestPermissions).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'My Day' });
  await waitFor(() => expect(PushNotifications.requestPermissions).toHaveBeenCalledTimes(1));
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  await screen.findByText(/Allow Medspread notifications in Android settings/);
  view.unmount();

  renderPatient(fetch, '/settings');
  await screen.findByText(/Allow Medspread notifications in Android settings/);
  expect(PushNotifications.requestPermissions).toHaveBeenCalledTimes(1);
  expect(PushNotifications.register).not.toHaveBeenCalled();
  expect(screen.getAllByRole<HTMLInputElement>('checkbox').map(({ checked, disabled }) => [checked, disabled]))
    .toEqual([[true, false], [true, false], [true, false]]);

  vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'prompt-with-rationale' });
  vi.mocked(PushNotifications.requestPermissions).mockResolvedValue({ receive: 'granted' });
  await user.click(screen.getByRole('button', { name: 'Enable notifications on this device' }));
  await screen.findByText('Enabling notifications…');
  expect(PushNotifications.requestPermissions).toHaveBeenCalledTimes(2);
  expect(PushNotifications.register).toHaveBeenCalledTimes(1);
});

it('requires an explicit debug recipient and a fresh exact preview before sending', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    switch (path) {
      case '/api/runtime-config': return Response.json({ debugTools: true });
      case '/api/debug/notifications/recipients': return Response.json([
        { id: 'a', name: 'Alex', username: 'alex', deviceCount: 0 },
        { id: 'b', name: 'Blair', username: 'blair', deviceCount: 2 },
      ]);
      case '/api/debug/notifications/preview': return Response.json({ title: 'Test title', body: 'Exact test body.' });
      case '/api/debug/notifications/send': return Response.json({ message: 'Test sent to 2 devices.' });
      default: return Response.json(null);
    }
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const user = userEvent.setup();
  await user.click(await screen.findByText('Test push notifications'));
  const recipient = await screen.findByRole('combobox', { name: 'Recipient' });
  const kind = screen.getByRole('combobox', { name: 'Notification type' });
  const preview = screen.getByRole<HTMLButtonElement>('button', { name: 'Preview test' });
  const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send test notification' });
  expect(preview.disabled).toBe(true);
  expect(send.disabled).toBe(true);
  expect(within(recipient).getByRole('option', { name: /Blair.*2 devices/ })).toBeTruthy();
  expect(within(recipient).getByRole('option', { name: /Alex.*No registered device/ })).toBeTruthy();
  await user.selectOptions(recipient, 'a');
  await user.click(preview);
  await screen.findByText('Exact test body.');
  expect(send.disabled).toBe(true);
  await user.selectOptions(recipient, 'b');
  await user.click(preview);
  await screen.findByText('Exact test body.');
  expect(screen.getByText('Test title')).toBeTruthy();
  await user.selectOptions(kind, within(kind).getByRole('option', { name: 'Medication is ready now' }));
  expect(send.disabled).toBe(true);
  expect(screen.queryByText('Exact test body.')).toBeNull();
  await user.click(preview);
  await screen.findByText('Exact test body.');
  await user.click(send);
  await screen.findByText('Test sent to 2 devices.');
  expect(screen.getByText('Exact test body.')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/api/debug/notifications/send', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ patientId: 'b', kind: 'ready' }),
  }));
});

it.each(['Requests', 'Settings'])('opens and reloads My Day when an Android reminder is tapped from %s', async (page) => {
  const callbacks = new Map<string, (event: never) => void>();
  vi.mocked(PushNotifications.addListener).mockImplementation(async (name, callback) => {
    callbacks.set(name, callback);
    return { remove: async () => { callbacks.delete(name); } };
  });
  vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'granted' });
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    switch (path) {
      case '/api/auth/session': return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
      case '/api/me/day': return Response.json({ date: '2026-11-27', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
      case '/api/me/notifications/preferences': return Response.json({ scheduledDoses: true, upcomingGroups: true, closing: true });
      case '/api/me/requests/all': return Response.json([]);
      default: return new Response(null, { status: 404 });
    }
  });
  renderPatient(fetch);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'My Day' });
  const dayReads = () => fetch.mock.calls.filter(([path]) => path === '/api/me/day').length;
  await waitFor(() => expect(dayReads()).toBe(1));
  const action = callbacks.get('pushNotificationActionPerformed');
  expect(action).toBeDefined();
  await user.click(screen.getByRole('link', { name: page }));
  await screen.findByRole('heading', { name: page, level: 1 });
  expect(callbacks.get('pushNotificationActionPerformed')).toBe(action);

  await act(async () => callbacks.get('pushNotificationActionPerformed')?.({
    actionId: 'tap', notification: { id: '1', data: { route: 'my-day' } },
  } as ActionPerformed as never));

  await screen.findByRole('heading', { name: 'My Day' });
  expect(screen.getByRole('link', { name: 'My Day' }).getAttribute('aria-current')).toBe('page');
  expect(dayReads()).toBe(2);
});

it.each([false, true])('handles a native tap received during verification (same account=%s)', async (sameAccount) => {
  let tap: ((event: ActionPerformed) => void) | undefined;
  vi.mocked(PushNotifications.addListener).mockImplementation(async (name, callback) => {
    if (name === 'pushNotificationActionPerformed') tap = callback as (event: ActionPerformed) => void;
    return { remove: async () => undefined };
  });
  let resolveSession!: (response: Response) => void;
  const verify = new Promise<Response>((resolve) => { resolveSession = resolve; });
  const patient = { name: 'Alex', username: 'alex', role: 'patient' };
  let sessions = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    if (path === '/api/auth/session') return ++sessions === 1 ? Response.json(patient) : verify;
    if (path === '/api/me/day') return Response.json({ date: '2026-11-27', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
    return Response.json([]);
  });
  renderPatient(fetch, '/requests');
  await screen.findByRole('heading', { name: 'Requests', level: 1 });
  fireEvent(window, new StorageEvent('storage', { key: 'medspread:session-changed', newValue: 'changed' }));
  await act(async () => tap?.({ actionId: 'tap', notification: { id: '1', data: { route: 'my-day' } } } as ActionPerformed));
  expect(fetch.mock.calls.some(([path]) => path === '/api/me/day')).toBe(false);
  await act(async () => resolveSession(Response.json(sameAccount ? patient : { ...patient, name: 'Blair', username: 'blair' })));
  expect(screen.getByRole('heading', { name: sameAccount ? 'My Day' : 'Requests', level: 1 })).toBeTruthy();
});

it('completes Android sign-out while clearing delivered notifications', async () => {
  vi.mocked(PushNotifications.addListener).mockResolvedValue({ remove: async () => undefined });
  vi.mocked(PushNotifications.removeAllDeliveredNotifications).mockImplementation(() => new Promise(() => {}));
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    if (path === '/api/auth/session') return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
    if (path === '/api/auth/logout') return new Response(null, { status: 204 });
    return Response.json([]);
  });
  renderPatient(fetch, '/requests');
  await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(PushNotifications.removeAllDeliveredNotifications).toHaveBeenCalledOnce();
});

it.each([false, true])('refreshes the open My Day in place when an Android reminder is tapped (exact=%s)', async (exact) => {
  let tap: ((event: ActionPerformed) => void) | undefined;
  vi.mocked(PushNotifications.addListener).mockImplementation(async (name, callback) => {
    if (name === 'pushNotificationActionPerformed') tap = callback as (event: ActionPerformed) => void;
    return { remove: async () => undefined };
  });
  const date = new Date().toISOString().slice(0, 10);
  const response = (name: string, time: string) => Response.json({
    dayId: 'current-day', date, timezone: 'UTC', scheduleStatus: 'approved',
    items: [{ kind: 'meeting', id: 'one', name, scheduledAt: `${date}T${time}:00.000Z`, durationMinutes: 10 }],
  });
  let finishRefresh!: (response: Response) => void;
  let dayReads = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    if (path === '/api/auth/session') return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
    if (path === '/api/me/day') return ++dayReads === 1 ? response('Original meeting', '13:00')
      : new Promise((resolve) => { finishRefresh = resolve; });
    return new Response(null, { status: 404 });
  });
  renderPatient(fetch);
  const row = await screen.findByRole('listitem', { name: 'Original meeting' });
  const scroll = vi.fn();
  row.scrollIntoView = scroll;
  const heading = screen.getByRole('heading', { name: 'My Day' });
  expect(tap).toBeDefined();

  const target = exact ? { dayId: 'current-day', date, itemId: 'one', scheduledAt: `${date}T13:00:00.000Z` } : {};
  await act(async () => tap?.({ actionId: 'tap', notification: { id: '1', data: { route: 'my-day', ...target } } } as ActionPerformed));

  expect(screen.getByRole('heading', { name: 'My Day' })).toBe(heading);
  expect(screen.getByRole('listitem', { name: 'Original meeting' })).toBe(row);
  expect(document.activeElement).not.toBe(row);
  expect(dayReads).toBe(2);
  await act(async () => finishRefresh(response('Updated meeting', '14:00')));
  expect(screen.getByRole('listitem', { name: 'Updated meeting' })).toBe(row);
  expect(screen.getByText(/Schedule updated at/)).toBeTruthy();
  if (exact) {
    expect(document.activeElement).toBe(row);
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
    expect(within(row).getByText(/notification time/i).textContent).toMatch(/1:00 PM/);
    expect(within(row).getByText('2:00 PM')).toBeTruthy();
  } else {
    expect(document.activeElement).not.toBe(row);
    expect(scroll).not.toHaveBeenCalled();
  }
});

it.each(['exact', 'moved repeat', 'wrong assignment', 'ambiguous', 'other patient', 'old date', 'removed', 'malformed'] as const)(
  'opens My Day from a retained launch intent (%s)', async (scenario) => {
    const date = new Date().toISOString().slice(0, 10);
    const time = `${date}T13:00:00.000Z`;
    const repeated = scenario !== 'exact' && scenario !== 'removed';
    const assignment = scenario === 'wrong assignment' ? 'other-assignment' : 'intended-item';
    const target = {
      route: 'my-day',
      dayId: scenario === 'other patient' ? 'other-day' : 'current-day',
      date: scenario === 'old date' ? '2026-10-01' : date,
      itemId: scenario === 'removed' ? 'missing-item' : repeated ? assignment + '-07:00' : assignment,
      scheduledAt: scenario === 'malformed' ? 'invalid' : time,
      ...(repeated && { meetingAssignmentId: assignment }),
    };
    vi.mocked(PushNotifications.addListener).mockImplementation(async (name, callback) => {
      if (name === 'pushNotificationActionPerformed') (callback as (event: ActionPerformed) => void)({
        actionId: 'tap', notification: { id: 'one', data: target },
      } as ActionPerformed);
      return { remove: async () => undefined };
    });
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'granted' });
    const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
      if (path === '/api/auth/session') return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
      if (path === '/api/me/day') return Response.json({
        dayId: 'current-day', date, timezone: 'UTC', scheduleStatus: 'approved',
        items: [
          { id: 'earlier-item', kind: 'meeting', name: 'Different meeting', scheduledAt: time, durationMinutes: 10 },
          { id: scenario === 'ambiguous' ? 'intended-item-06:00' : 'intended-item', kind: 'meeting', name: 'Intended meeting',
            scheduledAt: repeated ? `${date}T14:00:00.000Z` : time, durationMinutes: 10 },
          ...(scenario === 'ambiguous' ? [{ id: 'intended-item-08:00', kind: 'meeting', name: 'Repeated meeting',
            scheduledAt: `${date}T15:00:00.000Z`, durationMinutes: 10 }] : []),
        ],
      });
      return new Response(null, { status: 404 });
    });
    renderPatient(fetch, '/settings');
    const row = await screen.findByRole('listitem', { name: 'Intended meeting' });
    expect(screen.getByRole('link', { name: 'My Day' }).getAttribute('aria-current')).toBe('page');
    expect(fetch.mock.calls.filter(([path]) => path === '/api/me/day')).toHaveLength(1);
    const selected = scenario === 'exact' || scenario === 'moved repeat';
    expect(row.getAttribute('tabindex')).toBe(selected ? '-1' : null);
    expect(document.activeElement === row).toBe(selected);
    if (scenario === 'moved repeat') {
      expect(within(row).getByText('2:00 PM')).toBeTruthy();
      expect(within(row).getByText(/notification time/i).textContent).toMatch(/1:00 PM/);
    }
  },
);

it('opens staff Requests only for a staff request notification tap on Android', async () => {
  const callbacks = new Map<string, (event: never) => void>();
  vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
  vi.mocked(PushNotifications.addListener).mockImplementation(async (name, callback) => {
    callbacks.set(name, callback);
    return { remove: async () => { callbacks.delete(name); } };
  });
  vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'granted' });
  vi.mocked(PushNotifications.register).mockImplementation(async () => {
    callbacks.get('registration')?.({ value: 'staff-device' } as Token as never);
  });
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    if (path === '/api/staff/requests') return Response.json([{ status: 'sent' }]);
    if (path === '/api/staff/requests/all') return Response.json([]);
    if (path === '/api/me/notifications/device') return new Response(null, { status: 204 });
    return Response.json(null);
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  await screen.findByText('Notifications are enabled on this device.');
  expect(fetch).toHaveBeenCalledWith('/api/me/notifications/device', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ token: 'staff-device', username: 'test.doctor' }),
  }));

  const tap = async (route: string) => act(async () => callbacks.get('pushNotificationActionPerformed')?.({
    actionId: 'tap', notification: { id: '1', data: { route } },
  } as ActionPerformed as never));
  await tap('patient-requests');
  expect(screen.getByRole('heading', { name: 'Clinic settings' })).toBeTruthy();
  await tap('staff-requests');
  expect(await screen.findByRole('heading', { name: 'Requests', level: 1 })).toBeTruthy();
  expect(fetch.mock.calls.filter(([path]) => path === '/api/staff/requests')).toHaveLength(1);
  expect(fetch.mock.calls.filter(([path]) => path === '/api/staff/requests/all')).toHaveLength(1);
  const link = screen.getByRole('navigation', { name: 'Main navigation' }).querySelector('[aria-current]');
  expect(link?.getAttribute('aria-describedby')).toBeTruthy();
});
