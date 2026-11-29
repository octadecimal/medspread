import type { CapacitorConfig } from '@capacitor/cli';

const origin = process.env.MEDSPREAD_ANDROID_ORIGIN;
const hostname = origin === undefined ? undefined : URL.parse(origin)?.hostname;

if (origin !== undefined && (
  !hostname ||
  (origin.toLowerCase() !== `https://${hostname}` && origin.toLowerCase() !== `https://${hostname}/`) ||
  !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/.test(hostname)
)) {
  throw new Error('MEDSPREAD_ANDROID_ORIGIN must be an HTTPS origin with a DNS hostname and the default port.');
}

const config: CapacitorConfig = {
  appId: 'com.octadecimal.medspread',
  appName: 'Medspread',
  webDir: 'apps/web/dist',
  plugins: {
    // The app uses light backgrounds in both Android display modes.
    SystemBars: { style: 'LIGHT' },
    PushNotifications: { presentationOptions: ['alert'] },
  },
  server: hostname === undefined ? { hostname: 'localhost:18080', androidScheme: 'http' } : { hostname, androidScheme: 'https' },
};

export default config;
