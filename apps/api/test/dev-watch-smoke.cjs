const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { scripts } = require('../package.json');

test('the dev launcher ignores dependencies and reloads API and contract sources', { timeout: 20_000 }, async () => {
  const fixture = mkdtempSync(join(__dirname, '.dev-watch-'));
  const cwd = join(fixture, 'apps', 'api');
  const source = join(cwd, 'src', 'main.ts');
  const dependency = join(cwd, 'node_modules', 'fixture-dependency.js');
  const contract = join(fixture, 'packages', 'contracts', 'src', 'index.ts');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  mkdirSync(join(cwd, 'node_modules', 'ts-node'), { recursive: true });
  mkdirSync(join(fixture, 'packages', 'contracts', 'src'), { recursive: true });
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { dev: scripts.dev } }));
  writeFileSync(join(cwd, 'development.env'), 'NODE_ENV=development\n');
  writeFileSync(join(cwd, '.env'), 'MEDSPREAD_FCM_ENABLED=1\nGOOGLE_APPLICATION_CREDENTIALS=fixture-credentials.json\n');
  writeFileSync(join(cwd, 'node_modules', 'ts-node', 'register.js'), '');
  writeFileSync(dependency, 'module.exports = 1;\n');
  writeFileSync(contract, 'module.exports = 1;\n');
  const script = (version) => `
    require('fixture-dependency');
    const contract = require('../../../packages/contracts/src/index.ts');
    console.log('server ${version} contract ' + contract);
    console.log('FCM ' + process.env.MEDSPREAD_FCM_ENABLED + ' ' + process.env.GOOGLE_APPLICATION_CREDENTIALS);
    setInterval(() => {}, 60_000);
  `;
  writeFileSync(source, script(1));

  const env = { ...process.env };
  delete env.MEDSPREAD_FCM_ENABLED;
  delete env.GOOGLE_APPLICATION_CREDENTIALS;
  const child = spawn(process.execPath, ['--run', 'dev'], { cwd, env, detached: process.platform !== 'win32' });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const waitForOutput = async (text) => {
    const deadline = Date.now() + 5_000;
    while (!output.includes(text) && child.exitCode === null && Date.now() < deadline) await delay(25);
    assert.ok(output.includes(text), output);
  };

  try {
    await waitForOutput('server 1 contract 1');
    await waitForOutput('FCM 1 fixture-credentials.json');
    writeFileSync(dependency, 'module.exports = 2;\n');
    await delay(1_500);
    assert.equal(output.split('server 1 contract 1').length - 1, 1, output);
    writeFileSync(source, script(2));
    await waitForOutput('server 2 contract 1');
    writeFileSync(contract, 'module.exports = 2;\n');
    await waitForOutput('server 2 contract 2');
  } finally {
    if (child.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-child.pid, 'SIGTERM');
    }
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
  }
});
