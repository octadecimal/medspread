import type { RuntimeConfig } from '@medspread/contracts';
import { useEffect, useRef, useState } from 'react';
import { apiRequest, jsonRequest } from './api';
import workerUrl from './firebase-messaging-sw?worker&url';
import { isAndroidApp } from './native-notifications';
import { notificationMarker, notificationTap } from './web-notification-payload';

const devicePath = '/me/notifications/device';
const tokenKey = 'medspread:web-notification-device';
type DeviceStatus = 'checking' | 'prompt' | 'permission' | 'registering' | 'enabled' | 'blocked' | 'unavailable' | 'failed';

export function webDeviceToken() {
  try {
    return isAndroidApp() ? null : localStorage.getItem(tokenKey);
  } catch {
    return null;
  }
}

export async function clearWebNotifications() {
  if (isAndroidApp()) return;
  const registration = await navigator.serviceWorker?.getRegistration('/');
  for (const notification of await registration?.getNotifications() ?? []) notification.close();
}

async function activeWorker(registration: ServiceWorkerRegistration, signal: AbortSignal) {
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error('Notification worker is missing.');
  if (worker.state === 'activated') return;
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      worker.removeEventListener('statechange', check);
      clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const deadline = setTimeout(() => finish(new Error('Notification worker activation timed out.')), 10_000);
    const abort = () => finish(signal.reason);
    const check = () => {
      if (signal.aborted) abort();
      else if (worker.state === 'activated') finish();
      else if (worker.state === 'redundant') finish(new Error('Notification worker did not activate.'));
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.addEventListener('statechange', check);
    check();
  });
}

export function useWebNotifications(
  username: string,
  config: RuntimeConfig['webPush'],
) {
  const [status, setStatus] = useState<DeviceStatus>('checking');
  const enable = useRef<() => void>();

  useEffect(() => {
    if (!config || isAndroidApp()) return;
    const { vapidKey, ...firebase } = config;
    const controller = new AbortController();
    const { signal } = controller;
    const storageKey = tokenKey + ':' + username;
    const serviceWorker = navigator.serviceWorker;
    const scriptUrl = new URL(workerUrl, location.href);
    for (const [key, value] of Object.entries(firebase)) scriptUrl.searchParams.set(key, value);
    let supported = false;
    let working = false;
    let optedIn = false;
    let bound: string | undefined;
    let unsubscribe: (() => void) | undefined;
    const update = (next: DeviceStatus) => { if (!signal.aborted) setStatus(next); };
    const failure = () => update('failed');
    update('checking');

    async function check(prompt: boolean) {
      if (signal.aborted || working || !supported) return;
      working = true;
      try {
        if (prompt) optedIn = true;
        const shouldPrompt = prompt && Notification.permission === 'default';
        if (shouldPrompt) update('permission');
        const permission = shouldPrompt
          ? await Notification.requestPermission() : Notification.permission;
        if (signal.aborted) return;
        const enrolled = localStorage.getItem(storageKey);
        if (permission !== 'granted') {
          unsubscribe?.();
          unsubscribe = undefined;
          bound = undefined;
          if (enrolled) {
            await apiRequest(devicePath, { ...jsonRequest('DELETE', { token: enrolled, username }), signal }, 10_000);
            signal.throwIfAborted();
            localStorage.removeItem(storageKey);
          }
          update(permission === 'denied' ? 'blocked' : optedIn ? 'permission' : 'prompt');
          return;
        }
        if (!optedIn && !enrolled) {
          update('prompt');
          return;
        }
        if (!bound) update('registering');
        const registration = await serviceWorker.register(scriptUrl, { type: import.meta.env.DEV ? 'module' : 'classic', scope: '/' });
        await activeWorker(registration, signal);
        const [{ initializeApp }, { getMessaging, getToken, onMessage }] = await Promise.all([
          import('@firebase/app'), import('@firebase/messaging'),
        ]);
        signal.throwIfAborted();
        if (Notification.permission !== 'granted') {
          update(Notification.permission === 'denied' ? 'blocked' : 'permission');
          return;
        }
        const messaging = getMessaging(initializeApp(firebase));
        const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
        signal.throwIfAborted();
        if (token !== bound) {
          localStorage.setItem(tokenKey, token);
          await apiRequest(devicePath, { ...jsonRequest('POST', { token, username }), signal }, 10_000);
          signal.throwIfAborted();
          localStorage.setItem(storageKey, token);
          bound = token;
        }
        unsubscribe ??= onMessage(messaging, ({ notification, data, messageId }) => {
          if (signal.aborted || !notification?.title) return;
          void registration.showNotification(notification.title, {
            ...(notification.body !== undefined && { body: notification.body }),
            icon: '/icons/medspread-192.png',
            tag: messageId,
            data: { medspread: data },
          }).catch(failure);
        });
        update('enabled');
      } catch {
        failure();
      } finally {
        working = false;
      }
    }

    const resume = () => {
      if (document.visibilityState === 'visible') void check(false);
    };
    const refocus = () => { if (optedIn && !bound) resume(); };
    enable.current = () => void check(true);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', refocus);
    void (async () => {
      supported = window.isSecureContext && !!serviceWorker && typeof Notification !== 'undefined' && await (await import('@firebase/messaging')).isSupported();
      if (supported) await check(false);
      else update('unavailable');
    })().catch(failure);

    return () => {
      controller.abort();
      enable.current = undefined;
      unsubscribe?.();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', refocus);
    };
  }, [username, config]);

  return config && !isAndroidApp() ? { status, enable: () => enable.current?.() } : null;
}

export function useWebNotificationTaps(onTap: (data: Record<string, string>) => void) {
  useEffect(() => {
    if (isAndroidApp()) return;
    const workerPath = new URL(workerUrl, location.href).pathname;
    const tap = (payload: unknown) => {
      const data = notificationTap({ medspread: payload });
      if (data) onTap(data);
    };
    const receive = (event: MessageEvent) => {
      if (event.source instanceof ServiceWorker && new URL(event.source.scriptURL).pathname === workerPath) {
        tap(event.data?.[notificationMarker]);
      }
    };
    const hash = new URLSearchParams(location.hash.slice(1));
    if (hash.has(notificationMarker)) {
      history.replaceState(history.state, '', location.pathname + location.search);
      tap(Object.fromEntries(hash));
    }
    const serviceWorker = navigator.serviceWorker;
    serviceWorker?.addEventListener('message', receive);
    return () => serviceWorker?.removeEventListener('message', receive);
  }, [onTap]);
}
