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
  Capacitor: { getPlatform: vi.fn(() => 'web') },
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
    method: 'POST', body: JSON.stringify({ token: 'android-token' }),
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
  expect(PushNotifications.removeAllDeliveredNotifications).toHaveBeenCalledTimes(expired ? 1 : 2);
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
      case '/api/me/requests': return Response.json([]);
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
