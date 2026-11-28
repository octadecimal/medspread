const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const apiDirectory = resolve(__dirname, '..');
const entry = process.argv[2];
const testEnv = { ...process.env, NODE_ENV: 'development', MEDSPREAD_FCM_ENABLED: '0', MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS: '0' };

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
      password: 'test', name: 'Fictional runtime patient', medicationWindow: null, ...write(),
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
  test('the built API launcher listens on the configured port', async () => {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    await once(probe, 'close');

    const child = execFile(process.execPath, ['dist/main.js'], {
      cwd: apiDirectory,
      env: { ...testEnv, MEDSPREAD_DATABASE: ':memory:', MEDSPREAD_API_PORT: String(port) },
    });
    const exited = once(child, 'exit');
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const healthUrl = 'http://127.0.0.1:' + port + '/api/health';
    let response;
    try {
      const deadline = Date.now() + 8_000;
      while (child.exitCode === null && Date.now() < deadline) {
        response = await fetch(healthUrl, { signal: AbortSignal.timeout(500) }).catch(() => undefined);
        if (response?.ok) break;
        await delay(50);
      }
      assert.equal(response?.status, 200, 'Expected the API health endpoint on port ' + port + '\n' + stderr);
    } finally {
      if (child.exitCode === null) child.kill();
      await exited;
    }
  });

  test('the built API launcher rejects invalid ports', async () => {
    await assert.rejects(execute(process.execPath, ['dist/main.js'], {
      cwd: apiDirectory,
      timeout: 8_000,
      env: { ...testEnv, MEDSPREAD_DATABASE: ':memory:', MEDSPREAD_API_PORT: '0' },
    }), /MEDSPREAD_API_PORT must be an integer between 1 and 65535/);
  });

  for (const [mode, preload, main] of [
    ['dev source', ['-r', 'ts-node/register'], '../src/main.ts'],
    ['compiled', [], '../dist/main.js'],
  ]) {
    test(mode + ' starts the ledger API and scheduler worker', async () => {
      const options = { cwd: apiDirectory, timeout: 20_000, env: { ...testEnv, TS_NODE_PROJECT: resolve(apiDirectory, 'tsconfig.json') } };
      await execute(process.execPath, [...preload, __filename, main], options);
    });
  }
}
