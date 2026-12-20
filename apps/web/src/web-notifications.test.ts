import { act, renderHook, waitFor } from '@testing-library/react';
import { getToken, onMessage } from '@firebase/messaging';
import { afterEach, expect, it, vi } from 'vitest';
import { notificationTap } from './web-notification-payload';
import { useWebNotifications, useWebNotificationTaps, webDeviceToken } from './web-notifications';

vi.mock('@firebase/messaging', () => ({
  isSupported: async () => true,
  getMessaging: () => ({}),
  getToken: vi.fn(),
  onMessage: vi.fn(() => () => {}),
}));

it('routes a background request notification and carries no unrecognized fields', () => {
  expect(notificationTap({
    FCM_MSG: { data: { route: 'staff-requests', link: 'https://example.com', itemId: 'private' } },
  })).toEqual({ route: 'staff-requests' });
  expect(notificationTap({ medspread: { route: 'patient-requests' } })).toEqual({ route: 'patient-requests' });
  expect(notificationTap({ FCM_MSG: { data: { route: 'https://example.com' } } })).toBeUndefined();
});

it('preserves the fields needed to open a legacy reminder', () => {
  expect(notificationTap({ medspread: {
    route: 'my-day', dayId: 'day', date: '2026-11-28', itemId: 'dose',
    scheduledAt: '2026-11-28T17:00:00.000Z', meetingAssignmentId: 'meeting',
  } })).toEqual({
    route: 'my-day', dayId: 'day', date: '2026-11-28', itemId: 'dose',
    scheduledAt: '2026-11-28T17:00:00.000Z', meetingAssignmentId: 'meeting',
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  localStorage.clear();
});

const config = { apiKey: 'public-key', appId: 'web-app', projectId: 'project', messagingSenderId: '1', vapidKey: 'vapid' };

it('asks only on enable and ignores a Firebase token produced after sign-out', async () => {
  let finishToken!: (token: string) => void;
  vi.mocked(getToken).mockImplementation(() => new Promise((resolve) => { finishToken = resolve; }));
  const permission = {
    permission: 'default',
    requestPermission: vi.fn(async () => { permission.permission = 'granted'; return 'granted'; }),
  };
  vi.stubGlobal('Notification', permission);
  vi.stubGlobal('isSecureContext', true);
  const register = vi.fn(async () => ({ active: { state: 'activated' } }));
  const worker = Object.assign(new EventTarget(), { register });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { result, unmount } = renderHook(() => useWebNotifications('patient', config));
  await waitFor(() => expect(result.current?.status).toBe('prompt'));
  expect(permission.requestPermission).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();

  act(() => result.current?.enable());
  expect(permission.requestPermission).toHaveBeenCalledOnce();
  await waitFor(() => expect(getToken).toHaveBeenCalledOnce());
  unmount();
  await act(async () => finishToken('stale-token'));
  expect(fetch).not.toHaveBeenCalled();
  expect(webDeviceToken()).toBeNull();
});

it('binds the device to the signed-in account and displays foreground notifications', async () => {
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('isSecureContext', true);
  const showNotification = vi.fn(async () => {});
  const register = vi.fn(async () => ({ active: { state: 'activated' }, showNotification }));
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true, value: Object.assign(new EventTarget(), { register }),
  });
  vi.mocked(getToken).mockResolvedValue('current-token');
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  const { result } = renderHook(() => useWebNotifications('patient', config));
  await waitFor(() => expect(result.current?.status).toBe('prompt'));
  act(() => result.current?.enable());
  await waitFor(() => expect(result.current?.status).toBe('enabled'));
  expect(fetch).toHaveBeenCalledWith('/api/me/notifications/device', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ token: 'current-token', username: 'patient' }),
  }));
  expect(webDeviceToken()).toBe('current-token');

  const handler = vi.mocked(onMessage).mock.calls[0]?.[1];
  if (typeof handler !== 'function') throw new Error('Foreground listener is missing');
  handler({
    from: 'FCM', collapseKey: '', messageId: 'message-1',
    notification: { title: 'Request updated' }, data: { route: 'patient-requests' },
  });
  expect(showNotification).toHaveBeenCalledWith('Request updated', expect.objectContaining({
    tag: 'message-1', data: { medspread: { route: 'patient-requests' } },
  }));
});

it('captures a cold-start tap before browser enrollment or sign-in', () => {
  history.replaceState(null, '', '/#medspread-notification&route=patient-requests');
  const tap = vi.fn();
  renderHook(() => useWebNotificationTaps(tap));
  expect(tap).toHaveBeenCalledWith({ route: 'patient-requests' });
  expect(location.hash).toBe('');
});

it('shows permission guidance while the browser prompt is pending and after dismissal', async () => {
  let dismiss!: (permission: NotificationPermission) => void;
  const permission = {
    permission: 'default',
    requestPermission: vi.fn(() => new Promise<NotificationPermission>((resolve) => { dismiss = resolve; })),
  };
  vi.stubGlobal('Notification', permission);
  vi.stubGlobal('isSecureContext', true);
  const register = vi.fn(async () => ({ active: { state: 'activated' } }));
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true, value: Object.assign(new EventTarget(), { register }),
  });
  vi.mocked(getToken).mockResolvedValue('approved-token');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  const { result } = renderHook(() => useWebNotifications('patient', config));
  await waitFor(() => expect(result.current?.status).toBe('prompt'));
  act(() => result.current?.enable());
  expect(permission.requestPermission).toHaveBeenCalledOnce();
  expect(result.current?.status).toBe('permission');
  await act(async () => dismiss('default'));
  expect(result.current?.status).toBe('permission');
  expect(register).not.toHaveBeenCalled();

  permission.permission = 'granted';
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(result.current?.status).toBe('enabled'));
  expect(permission.requestPermission).toHaveBeenCalledOnce();
});
