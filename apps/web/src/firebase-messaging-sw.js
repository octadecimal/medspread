import { initializeApp } from '@firebase/app';
import { getMessaging } from '@firebase/messaging/sw';
import { notificationMarker, notificationTap } from './web-notification-payload';

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));

self.addEventListener('notificationclick', (event) => {
  const data = notificationTap(event.notification.data);
  if (!data) return;
  event.stopImmediatePropagation();
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const window = windows.find(({ url }) => new URL(url).origin === self.location.origin);
    const client = await window?.focus().catch(() => undefined);
    if (client) {
      client.postMessage({ [notificationMarker]: data });
    } else {
      await self.clients.openWindow('/#' + notificationMarker + '&' + new URLSearchParams(data));
    }
  })());
});

const runtime = new URL(self.location.href).searchParams;
const apiKey = runtime.get('apiKey');
const appId = runtime.get('appId');
const projectId = runtime.get('projectId');
const messagingSenderId = runtime.get('messagingSenderId');
if (apiKey && appId && projectId && messagingSenderId) {
  getMessaging(initializeApp({ apiKey, appId, projectId, messagingSenderId }));
}
