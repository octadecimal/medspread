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

function renderPatient(fetch: typeof globalThis.fetch) {
  vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
  vi.stubGlobal('fetch', fetch);
  return render(<MemoryRouter><App /></MemoryRouter>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  localStorage.clear();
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
  let settings = { upcoming: false, closing: false };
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
      case '/api/me/notifications':
        if (switched) return Response.json({ upcoming: false, closing: false });
        if (options?.method === 'PUT') settings = JSON.parse(String(options.body));
        return Response.json(settings);
      case '/api/me/day': return Response.json({ date: '2026-11-27', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
      default: return new Response(null, { status: 404 });
    }
  });
  renderPatient(fetch);
  const user = userEvent.setup();
  const notifications = within(await screen.findByRole('region', { name: 'Notifications' }));
  await user.click(await notifications.findByRole('button', { name: 'Enable notifications on this device' }));
  await notifications.findByText(lostResponse ? /Could not enable notifications/ : 'Notifications are enabled on this device.');
  expect(PushNotifications.requestPermissions).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api/me/notifications/device', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ token: 'android-token' }),
  }));
  await user.click(notifications.getByRole('checkbox', { name: /medication.*at the scheduled time.*group.*10 minutes before/i }));
  await waitFor(() => expect(settings).toEqual({ upcoming: true, closing: false }));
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
  await screen.findByRole('button', { name: 'Enable notifications on this device' });
  expect(fetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
    body: JSON.stringify({ username: nextAccount.username, password: 'test', notificationDeviceToken: 'android-token' }),
  }));
  expect(PushNotifications.removeAllDeliveredNotifications).toHaveBeenCalledTimes(expired ? 1 : 2);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Medication.*group/i }).checked).toBe(lostResponse);
  await act(async () => previousRegistration?.({ value: 'late-token' } as never));
  expect(fetch.mock.calls.filter(([path]) => path === '/api/me/notifications/device')).toHaveLength(1);
});

it('keeps both preferences available after Android denies permission without registering', async () => {
  vi.mocked(PushNotifications.addListener).mockResolvedValue({ remove: async () => {} });
  vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({ receive: 'prompt' });
  vi.mocked(PushNotifications.requestPermissions).mockResolvedValue({ receive: 'prompt-with-rationale' });
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    switch (path) {
      case '/api/auth/session': return Response.json({ name: 'Alex', username: 'alex', role: 'patient' });
      case '/api/me/day': return Response.json({ date: '2026-11-27', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
      default: return Response.json({ upcoming: false, closing: false });
    }
  });
  renderPatient(fetch);
  await userEvent.click(await screen.findByRole('button', { name: 'Enable notifications on this device' }));
  await screen.findByText(/Allow Medspread notifications in Android settings/);
  expect(PushNotifications.register).not.toHaveBeenCalled();
  expect(screen.getAllByRole<HTMLInputElement>('checkbox').map(({ checked, disabled }) => [checked, disabled]))
    .toEqual([[false, false], [false, false]]);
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

it('opens and reloads My Day when an Android reminder is tapped from Requests', async () => {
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
      case '/api/me/notifications': return Response.json({ upcoming: true, closing: true });
      case '/api/me/requests': return Response.json([]);
      default: return new Response(null, { status: 404 });
    }
  });
  renderPatient(fetch);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'My Day' });
  const dayReads = () => fetch.mock.calls.filter(([path]) => path === '/api/me/day').length;
  await waitFor(() => expect(dayReads()).toBe(1));
  await user.click(screen.getByRole('link', { name: 'Requests' }));
  await screen.findByText('No requests yet.');
  expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();

  await act(async () => callbacks.get('pushNotificationActionPerformed')?.({
    actionId: 'tap', notification: { id: '1', data: { route: 'my-day' } },
  } as ActionPerformed as never));

  await screen.findByRole('heading', { name: 'My Day' });
  expect(screen.getByRole('link', { name: 'My Day' }).getAttribute('aria-current')).toBe('page');
  expect(dayReads()).toBe(2);
});
