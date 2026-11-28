import type { MyDayReminderTarget } from '@medspread/contracts';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

export type NotificationText = { title: string; body: string; target?: MyDayReminderTarget };
export type PushOutcome = 'accepted' | 'unregistered' | 'failed';
export type PushTransport = (token: string, text: NotificationText, expiresAt: number) => Promise<PushOutcome>;
export const PUSH_TRANSPORT = Symbol('PUSH_TRANSPORT');

export function firebasePushTransport(): PushTransport | null {
  const enabled = process.env.MEDSPREAD_FCM_ENABLED ?? (process.env.GOOGLE_APPLICATION_CREDENTIALS ? '1' : '0');
  if (enabled !== '1') return null;
  const name = 'medspread-push';
  const messaging = getMessaging(getApps().find((app) => app.name === name) ?? initializeApp({}, name));
  return async (token, { target, ...notification }, expiresAt) => {
    const ttl = expiresAt - Date.now();
    if (ttl <= 0) return 'failed';
    try {
      await messaging.send({
        token, notification, data: { route: 'my-day', ...target },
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
