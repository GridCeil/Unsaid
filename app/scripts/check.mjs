import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import EmbeddedPostgres from 'embedded-postgres';

const appRoot = fileURLToPath(new URL('..', import.meta.url));

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { cwd: appRoot, stdio: 'inherit', env: { ...process.env, ...env }, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}

async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForHealth(url, server) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error('Browser test server exited before becoming healthy.');
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Browser test server did not become healthy within 15 seconds.');
}

async function runBrowserChecks(python, databaseUrl, limiterKey) {
  const port = await availablePort();
  const server = spawn(python, ['-m', 'waitress', '--host=127.0.0.1', `--port=${port}`, '--call', 'backend.server:create_app'], {
    cwd: appRoot,
    env: {
      ...process.env,
      APP_ENV: 'local',
      DATABASE_URL: databaseUrl,
      LIMITER_HASH_KEY: limiterKey,
      PUBLIC_POSTING_ENABLED: 'true',
    },
    stdio: 'inherit',
    windowsHide: true,
  });
  try {
    await waitForHealth(`http://127.0.0.1:${port}/api/health`, server);
    console.log('Running Playwright newsfeed browser checks.');
    run(process.execPath, ['--test', 'tests/newsfeed.browser.test.mjs'], { BROWSER_TEST_BASE_URL: `http://127.0.0.1:${port}` });
  } finally {
    if (server.exitCode === null) {
      server.kill();
      await new Promise(resolve => {
        server.once('exit', resolve);
        setTimeout(resolve, 5000).unref();
      });
    }
  }
}

export async function runChecks() {
  const localPython = join(appRoot, '.runtime', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3');
  const venvPython = join(appRoot, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const python = process.env.PYTHON || (existsSync(venvPython) ? venvPython : existsSync(localPython) ? localPython : process.platform === 'win32' ? 'python' : 'python3');
  run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'frontend/vite.config.js']);
  const directory = mkdtempSync(join(tmpdir(), 'unsaid-check-'));
  const port = await availablePort();
  const password = randomBytes(24).toString('hex');
  const webPassword = randomBytes(32).toString('base64url');
  const moderatorPassword = randomBytes(32).toString('base64url');
  const limiterKey = randomBytes(32).toString('base64url');
  const postgres = new EmbeddedPostgres({ databaseDir: join(directory, 'data'), user: 'postgres', password, port, persistent: false, initdbFlags: ['--locale=C', '--lc-messages=C', '--encoding=UTF8'], postgresFlags: ['-h', '127.0.0.1'], onLog: () => {}, onError: message => console.error(message) });
  let started = false;
  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    console.log('Running Flask integration tests against isolated PostgreSQL.');
    run(python, ['-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py', '-v'], {
      TEST_DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`,
      TEST_WEB_PASSWORD: webPassword,
      TEST_MODERATOR_PASSWORD: moderatorPassword,
      TEST_LIMITER_HASH_KEY: limiterKey,
    });
    const databaseUrl = `postgresql://unsaid_web:${encodeURIComponent(webPassword)}@127.0.0.1:${port}/postgres`;
    await runBrowserChecks(python, databaseUrl, limiterKey);
  } finally {
    if (started) await postgres.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runChecks();
}
