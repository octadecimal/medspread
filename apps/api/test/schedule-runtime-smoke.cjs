const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const apiDirectory = resolve(__dirname, '..');
const entry = process.argv[2];

async function exercise(modulePath) {
  const { createApp } = require(modulePath);
  const app = await createApp(':memory:');
  try {
    await app.listen(0, '127.0.0.1');
    const base = 'http://127.0.0.1:' + app.getHttpServer().address().port + '/api';
    let cookie;
    async function call(path, method, status, body) {
      const response = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data));
      return data;
    }

    const write = () => ({ idempotencyKey: randomUUID() });
    const occurredAt = new Date(Date.now() - 1000).toISOString();
    const date = occurredAt.slice(0, 10);
    await call('/health', 'GET', 200);
    await call('/auth/login', 'POST', 200, { username: 'test.doctor', password: 'test' });
    await call('/clinic-settings', 'PUT', 200, { timezone: 'UTC', medicationWindow: { start: '08:00', end: '09:00' } });
    const { id: patientId } = await call('/patients', 'POST', 201, {
      name: 'Fictional runtime patient', medicationWindow: null, ...write(),
    });
    const { id: medicationId } = await call('/medications', 'POST', 201, {
      name: 'Fictional runtime medication', strengthForm: 'Example form', doseInstructions: 'Example directions',
      requiredCount: 1, dailyMaximum: 1, allowedWindows: [], fixedTimes: [], minIntervalMinutes: null,
      maxIntervalMinutes: null, separations: [],
    });
    await call('/patients/' + patientId + '/regimen/' + date, 'PUT', 200, {
      ...write(), expectedVersion: 1, medicationId,
    });
    const day = await call('/patients/' + patientId + '/days/' + date, 'POST', 201, write());
    const events = '/doses/' + day.obligations[0].id + '/events';
    const recorded = await call(events, 'POST', 201, {
      ...write(), expectedVersion: day.version, status: 'given', occurredAt, staffDisplayName: 'Fictional runtime recorder',
      reason: 'Fictional retrospective runtime check',
    });
    const history = await call(events, 'GET', 200);
    assert.equal(history.effectiveEventId, recorded.event.id);
    assert.equal(history.events[0].occurredAt, occurredAt);
    const proposal = await call('/days/' + day.id + '/schedule-preview', 'POST', 201, {
      ...write(), expectedVersion: recorded.ownerDayVersion,
    });
    assert.equal(proposal.result.status, 'optimal');
    assert.deepEqual(proposal.result.assignments, []);
  } finally {
    await app.close();
  }
}

if (entry) {
  exercise(entry).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  for (const [mode, preload, main] of [
    ['dev source', ['-r', 'ts-node/register'], '../src/main.ts'],
    ['compiled', [], '../dist/main.js'],
  ]) {
    test(mode + ' starts the ledger API and scheduler worker', async () => {
      const options = { cwd: apiDirectory, timeout: 20_000, env: { ...process.env, NODE_ENV: 'development', MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS: '0', TS_NODE_PROJECT: resolve(apiDirectory, 'tsconfig.json') } };
      await execute(process.execPath, [...preload, __filename, main], options);
    });
  }
}
