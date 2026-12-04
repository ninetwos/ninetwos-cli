import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { configError } from './errors.js';
import { readBoundedFile, resolveUserPath } from './input.js';
import { envValue, type CliIO } from './io.js';

export type StorageKind = 'keychain' | 'file';

export interface ProfileConfig {
  storage: StorageKind;
  baseUrl?: string;
  apiKey?: string;
}

export interface ConfigData {
  version: 1;
  currentProfile: string;
  profiles: Record<string, ProfileConfig>;
}

export interface ConfigLocation {
  directory: string;
  file: string;
}

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const API_KEY = /^[^\s\p{Cc}]{1,4095}$/u;
const MAX_CONFIG_BYTES = 1_048_576;

export function emptyConfig(): ConfigData {
  return { version: 1, currentProfile: 'default', profiles: {} };
}

export function validateProfileName(name: string): string {
  if (!PROFILE.test(name)) {
    throw configError(
      'Profile names must be 1-64 characters using letters, digits, dot, underscore or hyphen.',
    );
  }
  return name;
}

export function validateApiKey(apiKey: string): string {
  const normalized = apiKey.endsWith('\n') ? apiKey.slice(0, -1) : apiKey;
  const withoutCr = normalized.endsWith('\r') ? normalized.slice(0, -1) : normalized;
  if (!API_KEY.test(withoutCr)) {
    throw configError(
      'The API key must be 1-4095 non-whitespace, printable characters with no control characters.',
    );
  }
  return withoutCr;
}

export function validateBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw configError('The API base URL must be an absolute URL.');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw configError('The API base URL must use HTTPS except for loopback development servers.');
  }
  if (url.username || url.password) {
    throw configError('The API base URL must not contain credentials.');
  }
  if (url.search || url.hash) {
    throw configError('The API base URL must not contain a query string or fragment.');
  }
  return url.toString().replace(/\/+$/, '');
}

export function resolveConfigLocation(io: CliIO, overrideDirectory?: string): ConfigLocation {
  const explicitFile = envValue(io, 'NINETWOS_CONFIG_FILE');
  if (explicitFile && !overrideDirectory) {
    const file = resolveUserPath(io, explicitFile);
    return { directory: dirname(file), file };
  }
  const envDirectory = overrideDirectory ?? envValue(io, 'NINETWOS_CONFIG_DIR');
  if (envDirectory) {
    const directory = resolveUserPath(io, envDirectory);
    return { directory, file: join(directory, 'config.json') };
  }
  const home = io.env.HOME ?? io.env.USERPROFILE ?? homedir();
  const xdg = envValue(io, 'XDG_CONFIG_HOME');
  const appData = envValue(io, 'APPDATA');
  const directory =
    process.platform === 'win32'
      ? join(appData ?? join(home, 'AppData', 'Roaming'), 'ninetwos')
      : join(xdg ?? join(home, '.config'), 'ninetwos');
  return { directory, file: join(directory, 'config.json') };
}

function assertSecureConfigMode(mode: number, file: string): void {
  if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
    throw configError(
      `Refusing to read ${file} because it is accessible by group or other users. Run: chmod 600 ${file}`,
      { path: file },
    );
  }
}

function parseConfig(text: string, file: string): ConfigData {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw configError(`Configuration is not valid JSON: ${file}`, { path: file });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw configError('Configuration must be a JSON object.');
  }
  const candidate = raw as Record<string, unknown>;
  if (candidate.version !== 1 || typeof candidate.currentProfile !== 'string') {
    throw configError('Configuration version or currentProfile is invalid.');
  }
  if (!candidate.profiles || typeof candidate.profiles !== 'object' || Array.isArray(candidate.profiles)) {
    throw configError('Configuration profiles must be an object.');
  }
  const profiles: Record<string, ProfileConfig> = {};
  for (const [name, value] of Object.entries(candidate.profiles as Record<string, unknown>)) {
    validateProfileName(name);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw configError(`Profile ${name} must be an object.`);
    }
    const record = value as Record<string, unknown>;
    if (record.storage !== 'keychain' && record.storage !== 'file') {
      throw configError(`Profile ${name} has an invalid storage backend.`);
    }
    const profile: ProfileConfig = { storage: record.storage };
    if (record.baseUrl !== undefined) {
      if (typeof record.baseUrl !== 'string') throw configError(`Profile ${name} baseUrl is invalid.`);
      profile.baseUrl = validateBaseUrl(record.baseUrl);
    }
    if (record.apiKey !== undefined) {
      if (record.storage !== 'file' || typeof record.apiKey !== 'string') {
        throw configError(`Profile ${name} contains an invalid file credential.`);
      }
      profile.apiKey = validateApiKey(record.apiKey);
    }
    if (record.storage === 'file' && !profile.apiKey) {
      throw configError(`Profile ${name} is missing its file credential.`);
    }
    profiles[name] = profile;
  }
  validateProfileName(candidate.currentProfile);
  return { version: 1, currentProfile: candidate.currentProfile, profiles };
}

export async function loadConfig(
  io: CliIO,
  overrideDirectory?: string,
): Promise<{ location: ConfigLocation; data: ConfigData }> {
  const location = resolveConfigLocation(io, overrideDirectory);
  const stat = await lstat(location.file).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw configError('Cannot inspect the CLI configuration file.', {
      reason: (error as NodeJS.ErrnoException).code ?? 'stat_failed',
    });
  });
  if (!stat) return { location, data: emptyConfig() };
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw configError('The CLI configuration path must be a regular file, not a link or directory.');
  }
  assertSecureConfigMode(stat.mode, location.file);
  const content = await readBoundedFile(io, location.file, MAX_CONFIG_BYTES);
  return { location, data: parseConfig(content.toString('utf8'), location.file) };
}

async function ensureDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 }).catch((error: unknown) => {
    throw configError('Cannot create the CLI configuration directory.', {
      reason: (error as NodeJS.ErrnoException).code ?? 'mkdir_failed',
    });
  });
}

async function writeConfigAtomic(location: ConfigLocation, data: ConfigData): Promise<void> {
  await ensureDirectory(location.directory);
  const temporary = join(
    location.directory,
    `.config.${process.pid}.${randomBytes(8).toString('hex')}.tmp`,
  );
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const handle = await open(temporary, 'wx', 0o600).catch((error: unknown) => {
    throw configError('Cannot create the CLI configuration file.', {
      reason: (error as NodeJS.ErrnoException).code ?? 'open_failed',
    });
  });
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close().catch(() => undefined);
  }
  try {
    await rename(temporary, location.file);
    await chmod(location.file, 0o600).catch(() => undefined);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw configError('Cannot replace the CLI configuration file.', {
      reason: (error as NodeJS.ErrnoException).code ?? 'rename_failed',
    });
  }
}

export async function saveProfile(
  io: CliIO,
  location: ConfigLocation,
  data: ConfigData,
  profileName: string,
  profile: ProfileConfig,
): Promise<ConfigData> {
  validateProfileName(profileName);
  const next: ConfigData = {
    version: 1,
    currentProfile: profileName,
    profiles: { ...data.profiles, [profileName]: profile },
  };
  await writeConfigAtomic(location, next);
  return next;
}

export async function removeProfile(
  io: CliIO,
  location: ConfigLocation,
  data: ConfigData,
  profileName: string,
): Promise<{ data: ConfigData; removed: boolean }> {
  if (!data.profiles[profileName]) return { data, removed: false };
  const profiles = { ...data.profiles };
  delete profiles[profileName];
  const remaining = Object.keys(profiles).sort();
  const next: ConfigData = {
    version: 1,
    currentProfile:
      data.currentProfile === profileName ? (remaining[0] ?? 'default') : data.currentProfile,
    profiles,
  };
  await writeConfigAtomic(location, next);
  return { data: next, removed: true };
}

export function selectedProfile(
  data: ConfigData,
  requested?: string,
): { name: string; profile: ProfileConfig | undefined } {
  const name = requested ?? data.currentProfile ?? 'default';
  validateProfileName(name);
  return { name, profile: data.profiles[name] };
}