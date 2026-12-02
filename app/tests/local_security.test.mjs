import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, chmodSync, writeFileSync, symlinkSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secureDirectory, loadCredentials, safeChildEnvironment, copyStoppedCluster } from '../scripts/secure-state.mjs';

function sandbox(t) {
  const path = mkdtempSync(join(tmpdir(), 'unsaid-local-security-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('protected state rejects broad permissions and symbolic links', t => {
  const root = sandbox(t);
  const insecure = join(root, 'insecure');
  mkdirSync(insecure, { mode: 0o755 });
  assert.throws(() => secureDirectory(insecure), /permissions/);
  const target = join(root, 'target');
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, join(root, 'alias'));
  assert.throws(() => secureDirectory(join(root, 'alias')), /symbolic/);
});

test('credentials persist unique secrets and reject unsafe credential files', t => {
  const root = sandbox(t);
  const initial = loadCredentials(root);
  assert.equal(new Set(Object.values(initial)).size, 4);
  assert.deepEqual(loadCredentials(root), initial);
  chmodSync(join(root, 'credentials.json'), 0o644);
  assert.throws(() => loadCredentials(root), /permissions/);
});

test('web child environment excludes all inherited credentials', () => {
  const env = safeChildEnvironment({ PATH: '/bin', HOME: '/home/test', DATABASE_URL: 'admin-secret', MIGRATION_DATABASE_URL: 'secret', MODERATOR_DATABASE_URL: 'secret', AWS_SECRET_ACCESS_KEY: 'secret', WEB_DATABASE_PASSWORD: 'secret', UNSAID_STATE_DIR: 'private' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/home/test' });
});

test('cold backup refuses a running cluster and internal symlinks', t => {
  const root = sandbox(t);
  const source = join(root, 'source');
  mkdirSync(source, { mode: 0o700 });
  writeFileSync(join(source, 'PG_VERSION'), '18');
  writeFileSync(join(source, 'postmaster.pid'), '123');
  assert.throws(() => copyStoppedCluster(source, join(root, 'backup')), /running/);
  rmSync(join(source, 'postmaster.pid'));
  symlinkSync('/etc', join(source, 'external'));
  assert.throws(() => copyStoppedCluster(source, join(root, 'backup')), /symbolic/);
});

test('cold backup preserves files without changing the source', t => {
  const root = sandbox(t);
  const source = join(root, 'source');
  mkdirSync(source, { mode: 0o700 });
  writeFileSync(join(source, 'PG_VERSION'), '18');
  writeFileSync(join(source, 'sample'), 'synthetic data', { mode: 0o600 });
  copyStoppedCluster(source, join(root, 'backup'));
  assert.equal(readFileSync(join(root, 'backup', 'sample'), 'utf8'), 'synthetic data');
  assert.equal(readFileSync(join(source, 'sample'), 'utf8'), 'synthetic data');
  assert.throws(() => copyStoppedCluster(source, join(root, 'backup')), /exists/);
});
