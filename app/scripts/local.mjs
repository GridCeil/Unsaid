import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { startLocalHttps } from './local-https.mjs';
import { copyStoppedCluster, loadCredentials, safeChildEnvironment, secureDirectory, stateDirectory, verifyPrivateFile } from './secure-state.mjs';

// embedded-postgres creates a temporary initdb password file using the process umask.
process.umask(0o077);
const root = fileURLToPath(new URL('..', import.meta.url));
const legacy = join(root, '.runtime');
const python = process.env.PYTHON || (existsSync(join(root, '.venv/bin/python')) ? join(root, '.venv/bin/python') : 'python3');
const inherited = safeChildEnvironment();
const port = Number(process.env.LOCAL_DB_PORT || 55432);
const webPort = Number(process.env.PORT || 5000);
const httpsPort = Number(process.env.HTTPS_PORT || 5443);
let postgres;
let server;
let transport;
let stopping = false;
let started = false;

function run(command, args, env = {}, capture = false) {
  const result = spawnSync(command, args, { cwd: root, env: { ...inherited, ...env }, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`Local command failed: ${args[0] || command}.`);
  return result.stdout?.trim();
}

function localTlsCredentials(state) {
  const path = join(state, 'localhost-tls.pem');
  if (!existsSync(path)) {
    const pem = run('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
      '-noenc', '-days', '365', '-subj', '/CN=localhost/O=Unsaid Local',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-addext', 'basicConstraints=critical,CA:FALSE',
      '-addext', 'keyUsage=critical,digitalSignature',
      '-addext', 'extendedKeyUsage=serverAuth',
      '-keyout', '-', '-out', '-',
    ], {}, true);
    const temporary = join(state, `localhost-tls-${randomBytes(8).toString('hex')}.tmp`);
    writeFileSync(temporary, pem + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  }
  verifyPrivateFile(path);
  const pem = readFileSync(path);
  return {
    cert: new X509Certificate(pem).toString(),
    key: createPrivateKey(pem).export({ format: 'pem', type: 'pkcs8' }),
  };
}

function cluster(directory, password, dbPort) {
  return new EmbeddedPostgres({ databaseDir: directory, user: 'postgres', password, port: dbPort, persistent: true, authMethod: 'scram-sha-256', initdbFlags: ['--locale=C', '--lc-messages=C', '--encoding=UTF8'], postgresFlags: ['-h', '127.0.0.1'], onLog: () => {}, onError: () => {} });
}

function url(role, password, dbPort = port) {
  return `postgresql://${role}:${encodeURIComponent(password)}@127.0.0.1:${dbPort}/postgres`;
}

function databaseCommand(action, password, dbPort, extra = {}) {
  return run(python, ['scripts/local-database.py', action], { LOCAL_DB_PORT: String(dbPort), LOCAL_ADMIN_PASSWORD: password, ...extra }, true);
}

async function availablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
  const value = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return value;
}

function migrateSchema(credentials, password = credentials.admin) {
  run(python, ['-m', 'backend.manage', 'migrate'], {
    MIGRATION_DATABASE_URL: url('postgres', password),
    WEB_DATABASE_PASSWORD: credentials.web,
    MODERATOR_DATABASE_PASSWORD: credentials.moderator,
  });
}

async function migrateExisting(state, credentials) {
  const source = join(legacy, 'local-postgres');
  const passwordPath = join(legacy, 'local-db-password');
  if (!existsSync(source) || !existsSync(passwordPath)) throw new Error('No complete legacy database and password pair was found.');
  const destination = join(state, 'postgres');
  if (existsSync(destination) || existsSync(join(state, 'migration-pending'))) throw new Error('Migration state already exists. Preserve it and recover from the protected backup before retrying.');
  const oldPassword = readFileSync(passwordPath, 'utf8').trim();
  const backupRoot = secureDirectory(join(state, 'backups'));
  const backup = join(backupRoot, `legacy-${Date.now()}-${randomBytes(4).toString('hex')}`);
  copyStoppedCluster(source, backup);
  writeFileSync(join(state, 'migration-pending'), backup, { mode: 0o600, flag: 'wx' });
  const verification = join(state, 'restore-verification');
  copyStoppedCluster(backup, verification);
  const verificationPort = await availablePort();
  const restored = cluster(verification, oldPassword, verificationPort);
  let expected;
  try {
    await restored.start();
    expected = databaseCommand('fingerprint', oldPassword, verificationPort);
  } finally {
    await restored.stop();
  }
  // Only the disposable verification copy is removed; the verified backup is retained.
  rmSync(verification, { recursive: true });
  copyStoppedCluster(backup, destination);
  postgres = cluster(destination, oldPassword, port);
  await postgres.start();
  started = true;
  migrateSchema(credentials, oldPassword);
  if (databaseCommand('fingerprint', oldPassword, port) !== expected) throw new Error('Post verification failed after migration. Backup and legacy data are preserved.');
  databaseCommand('rotate', oldPassword, port, { LOCAL_NEW_ADMIN_PASSWORD: credentials.admin });
  writeFileSync(join(state, 'migration-verified.json'), JSON.stringify({ backup, fingerprint: JSON.parse(expected), verifiedAt: new Date().toISOString() }), { mode: 0o600, flag: 'wx' });
  renameSync(join(state, 'migration-pending'), join(state, 'migration-complete'));
  console.log('Local migration and backup restore verified. New cluster rejects the old password. Legacy data and protected backup remain available for recovery.');
}

async function stop() {
  if (stopping) return;
  stopping = true;
  await transport?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill();
    await new Promise(resolve => { server.once('exit', resolve); setTimeout(resolve, 5000).unref(); });
  }
  if (started) await postgres.stop();
}

try {
  const migrate = process.argv.includes('--migrate-existing');
  const ports = migrate ? [port] : [port, webPort, httpsPort];
  if (!ports.every(value => Number.isInteger(value) && value > 0 && value < 65536) || new Set(ports).size !== ports.length) {
    throw new Error('Use distinct ports between 1 and 65535.');
  }
  if (process.argv.slice(2).some(value => value !== '--migrate-existing')) throw new Error('Usage: npm run local [-- --migrate-existing]');
  const state = stateDirectory(root);
  const credentials = loadCredentials(state);
  const databaseDir = join(state, 'postgres');
  if (migrate) {
    await migrateExisting(state, credentials);
    await stop();
  } else {
    if (existsSync(join(state, 'migration-pending'))) throw new Error('An incomplete migration requires recovery before starting. Legacy data and backup are preserved.');
    if (!existsSync(join(databaseDir, 'PG_VERSION')) && existsSync(join(legacy, 'local-postgres', 'PG_VERSION'))) throw new Error('Legacy posts detected. Stop the old server, then run npm run local -- --migrate-existing.');
    run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'frontend/vite.config.js']);
    postgres = cluster(databaseDir, credentials.admin, port);
    if (!existsSync(join(databaseDir, 'PG_VERSION'))) {
      mkdirSync(databaseDir, { mode: 0o700 });
      await postgres.initialise();
    }
    await postgres.start();
    started = true;
    migrateSchema(credentials);
    const tls = localTlsCredentials(state);
    const socketPath = join(state, 'waitress.sock');
    server = spawn(python, [
      '-m', 'waitress', `--unix-socket=${socketPath}`, '--url-scheme=https',
      '--trusted-proxy=localhost', '--trusted-proxy-headers=x-forwarded-for',
      '--call', 'backend.server:create_app',
    ], {
      cwd: root,
      env: {
        ...inherited,
        DATABASE_URL: url('unsaid_web', credentials.web),
        LIMITER_HASH_KEY: credentials.limiter,
        APP_ENV: 'local',
        UNSAID_SITE_ORIGIN: `https://localhost:${httpsPort}`,
      },
      stdio: 'inherit',
      windowsHide: true,
    });
    server.on('error', async () => { console.error('Local web server failed to start.'); process.exitCode = 1; await stop(); });
    server.on('exit', async code => {
      if (stopping) return;
      process.exitCode = code || 1;
      await stop();
    });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    transport = await startLocalHttps({ webPort, httpsPort, socketPath, ...tls });
    if (stopping) await transport.close();
    else console.log(`Unsaid starting at https://localhost:${httpsPort}. HTTP port ${webPort} redirects to HTTPS.`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Local startup failed.');
  process.exitCode = 1;
  await stop();
}
