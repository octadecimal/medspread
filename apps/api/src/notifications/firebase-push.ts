import type { MyDayReminderTarget, WebPushConfig } from '@medspread/contracts';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

export type NotificationText = { title: string; body: string; target?: MyDayReminderTarget; route?: 'staff-requests' | 'patient-requests' };
export type PushOutcome = 'accepted' | 'unregistered' | 'failed';
export type PushTransport = (token: string, text: NotificationText, expiresAt: number) => Promise<PushOutcome>;
export const PUSH_TRANSPORT = Symbol('PUSH_TRANSPORT');

export function webPushConfig(): WebPushConfig | undefined {
  const apiKey = process.env.MEDSPREAD_FCM_WEB_API_KEY;
  const appId = process.env.MEDSPREAD_FCM_WEB_APP_ID;
  const projectId = process.env.MEDSPREAD_FCM_WEB_PROJECT_ID;
  const messagingSenderId = process.env.MEDSPREAD_FCM_WEB_MESSAGING_SENDER_ID;
  const vapidKey = process.env.MEDSPREAD_FCM_WEB_VAPID_KEY;
  if (apiKey && appId && projectId && messagingSenderId && vapidKey) {
    return { apiKey, appId, projectId, messagingSenderId, vapidKey };
  }
}

export function firebasePushTransport(): PushTransport | null {
  const enabled = process.env.MEDSPREAD_FCM_ENABLED ?? (process.env.GOOGLE_APPLICATION_CREDENTIALS ? '1' : '0');
  if (enabled !== '1') return null;
  const name = 'medspread-push';
  const messaging = getMessaging(getApps().find((app) => app.name === name) ?? initializeApp({}, name));
  return async (token, { target, route = 'my-day', ...notification }, expiresAt) => {
    const ttl = expiresAt - Date.now();
    if (ttl <= 0) return 'failed';
    try {
      await messaging.send({
        token, notification, data: { route, ...target },
        webpush: { headers: { TTL: String(Math.ceil(ttl / 1000)) } },
        android: { priority: 'high', ttl, restrictedPackageName: 'com.octadecimal.medspread' },
      });
      return 'accepted';
    } catch (error) {
      const code = (error as { code?: string }).code;
      return code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token'
        ? 'unregistered' : 'failed';
    }
  };
}
