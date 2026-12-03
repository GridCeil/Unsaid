import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function secureDirectory(path) {
  if (process.platform === 'win32') throw new Error('Native Windows credential ACL verification is unavailable. Run local mode in WSL with private Linux storage, or use Docker secrets.');
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (info.isSymbolicLink()) throw new Error('Protected storage must not be a symbolic link.');
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('Protected storage permissions must be owner-only (0700).');
  const canonical = realpathSync(path);
  if (/^\/mnt\/[a-z](\/|$)/i.test(canonical)) throw new Error('Store credentials on the Linux filesystem, outside a Windows mount.');
  return canonical;
}

export function stateDirectory(project, env = process.env) {
  const identity = createHash('sha256').update(realpathSync(project)).digest('hex').slice(0, 16);
  return secureDirectory(env.UNSAID_STATE_DIR || join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'unsaid', identity));
}

export function verifyPrivateFile(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink() || !info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('Credential file permissions must be owner-only (0600), with no symbolic link.');
}

export function saveCredentials(directory, credentials) {
  secureDirectory(directory);
  const path = join(directory, 'credentials.json');
  if (existsSync(path)) verifyPrivateFile(path);
  const temporary = join(directory, `credentials-${randomBytes(8).toString('hex')}.tmp`);
  writeFileSync(temporary, JSON.stringify(credentials), { mode: 0o600, flag: 'wx' });
  verifyPrivateFile(temporary);
  renameSync(temporary, path);
}

export function loadCredentials(directory) {
  secureDirectory(directory);
  const path = join(directory, 'credentials.json');
  if (!existsSync(path)) {
    const credentials = Object.fromEntries(['admin', 'web', 'moderator', 'limiter'].map(key => [key, randomBytes(32).toString('hex')]));
    saveCredentials(directory, credentials);
  }
  verifyPrivateFile(path);
  const credentials = JSON.parse(readFileSync(path, 'utf8'));
  if (Object.keys(credentials).sort().join(',') !== 'admin,limiter,moderator,web' || Object.values(credentials).some(value => !/^[a-f0-9]{64}$/.test(value))) throw new Error('Invalid protected credential file.');
  return credentials;
}

export function safeChildEnvironment(source = process.env) {
  return Object.fromEntries(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'WINDIR', 'TMPDIR', 'TMP', 'TEMP'].filter(key => source[key] !== undefined).map(key => [key, source[key]]));
}

function checkTree(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) throw new Error('Cold backup refuses internal symbolic links, including external tablespaces.');
  if (info.isDirectory()) for (const entry of readdirSync(path)) checkTree(join(path, entry));
  else if (!info.isFile()) throw new Error('Cold backup requires ordinary files and directories.');
}

function protectTree(path) {
  const info = lstatSync(path);
  chmodSync(path, info.isDirectory() ? 0o700 : 0o600);
  if (info.isDirectory()) for (const entry of readdirSync(path)) protectTree(join(path, entry));
}

export function copyStoppedCluster(source, destination) {
  const canonical = realpathSync(source);
  if (existsSync(join(canonical, 'postmaster.pid'))) throw new Error('Database may be running. Stop it cleanly before taking a cold backup.');
  if (!existsSync(join(canonical, 'PG_VERSION'))) throw new Error('Source is not a PostgreSQL cluster.');
  if (existsSync(destination)) throw new Error('Backup destination already exists.');
  if (resolve(destination).startsWith(`${canonical}/`)) throw new Error('Backup cannot be inside its source.');
  secureDirectory(dirname(destination));
  checkTree(canonical);
  cpSync(canonical, destination, { recursive: true, errorOnExist: true, force: false });
  protectTree(destination);
  return destination;
}
