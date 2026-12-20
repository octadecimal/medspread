import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

function port(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error('Invalid port for ' + name);
  return value;
}
const apiPort = port('MEDSPREAD_E2E_API_PORT', 17301);
const webPort = port('MEDSPREAD_E2E_WEB_PORT', 17302);
if (apiPort === webPort) throw new Error('The API and web ports must be different.');
const baseURL = 'http://127.0.0.1:' + webPort;
const env = { MEDSPREAD_API_PORT: String(apiPort) };
const root = resolve(import.meta.dirname, '../../..');

export default defineConfig({
  testDir: '.',
  outputDir: resolve(root, 'test-results'),
  forbidOnly: !!process.env.CI,
  updateSnapshots: 'none',
  snapshotPathTemplate: '{testDir}/baselines/{arg}{ext}',
  workers: 1,
  timeout: 60_000,
  use: { baseURL, browserName: 'chromium', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    {
      command: 'node e2e/start-api.cjs', cwd: resolve(root, 'apps/web'), env: { ...env, NODE_ENV: 'development' },
      url: 'http://127.0.0.1:' + apiPort + '/api/health', reuseExistingServer: false,
    },
    {
      command: 'node ../../node_modules/vite/bin/vite.js --strictPort --port ' + webPort,
      cwd: resolve(root, 'apps/web'), env, url: baseURL, reuseExistingServer: false,
    },
  ],
});
