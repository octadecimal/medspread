import { Capacitor, registerPlugin } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import type { MyDayReminderTarget } from '@medspread/contracts';
import { useEffect, useRef, useState } from 'react';
import { hasAndroidServerSwitcher } from './AndroidServer';
import { apiRequest, jsonRequest } from './api';

const support = registerPlugin<{ check(): Promise<{ available: boolean; enabled: boolean }> }>('NotificationSupport');
const devicePath = '/me/notifications/device';
const lastDeviceTokenKey = 'medspread:notification-device';
const permissionRequestedKey = 'medspread:notification-permission-requested';
export type DeviceStatus = 'checking' | 'registering' | 'enabled' | 'blocked' | 'unavailable' | 'failed';
export type DayNotificationTap = { target: MyDayReminderTarget | undefined };
export type NotificationTapData = Record<string, unknown>;

export function dayNotificationTap(data: NotificationTapData): DayNotificationTap {
  const { dayId, date, itemId, scheduledAt, meetingAssignmentId } = data;
  const target = typeof dayId === 'string' && dayId && typeof itemId === 'string' && itemId
    && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && typeof scheduledAt === 'string' && Number.isFinite(Date.parse(scheduledAt))
    && new Date(scheduledAt).toISOString() === scheduledAt
    ? { dayId, date, itemId, scheduledAt,
        ...(typeof meetingAssignmentId === 'string' && meetingAssignmentId && { meetingAssignmentId }),
      } : undefined;
  return { target };
}

function androidPushBlocked() {
  return hasAndroidServerSwitcher() && location.protocol !== 'https:';
}

export function isAndroidApp() {
  return Capacitor.getPlatform() === 'android';
}

export function notificationDeviceToken() {
  try {
    return isAndroidApp() && !androidPushBlocked() ? localStorage.getItem(lastDeviceTokenKey) : null;
  } catch {
    return null;
  }
}

export async function clearDeliveredNotifications() {
  if (isAndroidApp()) await PushNotifications.removeAllDeliveredNotifications();
}

export function useNativeNotifications(username: string, onTap: (data: NotificationTapData) => void) {
  const android = isAndroidApp();
  const blocked = androidPushBlocked();
  const [status, setStatus] = useState<DeviceStatus>(blocked ? 'unavailable' : 'checking');
  const enable = useRef<() => void>();

  useEffect(() => {
    if (!android || blocked) return;
    const storageKey = 'medspread:notification-device:' + username;
    const controller = new AbortController();
    const { signal } = controller;
    let enrolled: string | null;
    try {
      enrolled = localStorage.getItem(storageKey);
    } catch {
      // A blocked preference store must not prevent notification tap handling.
      enrolled = null;
    }
    let bound: string | undefined;
    let accepting = false;
    let checking = false;
    let timer: number | undefined;
    let writes = Promise.resolve();
    const stop = () => {
      accepting = false;
      window.clearTimeout(timer);
    };
    const fail = () => {
      stop();
      bound = undefined;
      if (!signal.aborted) setStatus('failed');
    };
    const action = PushNotifications.addListener('pushNotificationActionPerformed', (event) => {
      const data = event.notification.data;
      if (!signal.aborted && event.actionId === 'tap' && data) onTap(data);
    });
    const registration = PushNotifications.addListener('registration', ({ value: token }) => {
      if (signal.aborted || !accepting) return;
      writes = writes.then(async () => {
        if (signal.aborted || !accepting || token === bound) return;
        // A later sign-in can unlink this token if the server registers it but the response is lost.
        localStorage.setItem(lastDeviceTokenKey, token);
        await apiRequest(devicePath, { ...jsonRequest('POST', { token, username }), signal }, 10_000);
        if (signal.aborted) return;
        bound = enrolled = token;
        localStorage.setItem(storageKey, token);
        window.clearTimeout(timer);
        setStatus('enabled');
      }).catch(fail);
    });
    const registrationError = PushNotifications.addListener('registrationError', () => {
      if (!signal.aborted && accepting && !bound) fail();
    });
    const listeners = [action, registration, registrationError];
    const ready = Promise.all(listeners);

    async function check(reason: 'sign-in' | 'resume' | 'retry') {
      if (signal.aborted || checking || (accepting && !bound)) return;
      checking = true;
      try {
        await ready;
        const system = await support.check();
        if (signal.aborted) return;
        if (!system.available) {
          setStatus('unavailable');
          return;
        }
        let { receive } = await PushNotifications.checkPermissions();
        let { enabled } = system;
        if (signal.aborted) return;
        const firstPrompt = reason === 'sign-in' && receive === 'prompt'
          && !localStorage.getItem(permissionRequestedKey) && !notificationDeviceToken();
        const retry = reason === 'retry' && (receive === 'prompt' || receive === 'prompt-with-rationale');
        if (firstPrompt || retry) {
          localStorage.setItem(permissionRequestedKey, '1');
          ({ receive } = await PushNotifications.requestPermissions());
          ({ enabled } = await support.check());
        }
        if (signal.aborted) return;
        if (receive !== 'granted' || !enabled) {
          stop();
          await writes;
          bound = undefined;
          if (enrolled && !signal.aborted) {
            await apiRequest(devicePath, { ...jsonRequest('DELETE', { token: enrolled, username }), signal }, 10_000);
            if (!signal.aborted) {
              localStorage.removeItem(storageKey);
              enrolled = null;
            }
          }
          if (!signal.aborted) setStatus('blocked');
          return;
        }
        if (bound) return;
        accepting = true;
        setStatus('registering');
        timer = window.setTimeout(fail, 20_000);
        await PushNotifications.register();
      } catch {
        fail();
      } finally {
        checking = false;
      }
    }

    const resumed = () => {
      if (document.visibilityState === 'visible') void check('resume');
    };
    enable.current = () => void check('retry');
    void check('sign-in');
    document.addEventListener('visibilitychange', resumed);
    return () => {
      controller.abort();
      stop();
      document.removeEventListener('visibilitychange', resumed);
      for (const listener of listeners) void listener.then((handle) => handle.remove()).catch(() => {});
    };
  }, [android, blocked, onTap, username]);

  return android ? { status, enable: () => enable.current?.() } : null;
}
