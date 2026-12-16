import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { booleanOption, jsonRequested, stringOption } from '../args.js';
import {
  loadConfig,
  removeProfile,
  selectedProfile,
  validateBaseUrl,
  type StorageKind,
} from '../config.js';
import {
  configureCredential,
  removeStoredCredential,
  resolveCredential,
} from '../credentials.js';
import { EXIT_CODES, CliError, inputError, missingApiKey, usageError } from '../errors.js';
import { readBoundedFile, readBoundedStdin, MAX_API_KEY_BYTES } from '../input.js';
import { envValue, writeLine, type CliIO } from '../io.js';
import { printHuman, printJson, printWarning } from '../output.js';
import { clientSettings, createClient } from '../sdk.js';
import type { ParsedCommand } from '../args.js';
import { loginCommand } from './device-login.js';

function getMissingApiKey(message: string, details?: Record<string, unknown>): CliError {
  return missingApiKey(message, details);
}

async function promptSecret(io: CliIO, prompt: string): Promise<string> {
  if (!io.stdin.isTTY || !io.stderr.isTTY) {
    throw getMissingApiKey(
      'No API key source was supplied in this non-interactive session. Use --api-key-stdin, --api-key-file, --api-key-env, or NINETWOS_API_KEY.',
    );
  }
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) io.stderr.write(chunk.toString());
      callback();
    },
  });
  const rl = createInterface({
    input: io.stdin as NodeJS.ReadStream,
    output,
    terminal: true,
  });
  try {
    io.stderr.write(prompt);
    muted = true;
    const answer = await new Promise<string>((resolve) => rl.question('', resolve));
    return answer;
  } finally {
    muted = false;
    rl.close();
    writeLine(io.stderr);
  }
}

async function readApiKey(
  io: CliIO,
  values: ParsedCommand['values'],
): Promise<{ apiKey: string; source: string }> {
  const fromEnvironment = stringOption(values, 'api-key-env');
  const fromStdin = booleanOption(values, 'api-key-stdin') === true;
  const fromFile = stringOption(values, 'api-key-file');
  const selected = [fromEnvironment !== undefined, fromStdin, fromFile !== undefined].filter(
    Boolean,
  ).length;
  if (selected > 1) {
    throw usageError('Choose only one API key source: --api-key-env, --api-key-stdin, or --api-key-file.');
  }
  if (fromEnvironment) {
    const value = envValue(io, fromEnvironment);
    if (!value) throw getMissingApiKey(`Environment variable ${fromEnvironment} is empty or unset.`);
    return { apiKey: value, source: `env:${fromEnvironment}` };
  }
  if (fromStdin) {
    const value = (await readBoundedStdin(io, MAX_API_KEY_BYTES)).toString('utf8');
    return { apiKey: value, source: 'stdin' };
  }
  if (fromFile) {
    const value = (await readBoundedFile(io, fromFile, MAX_API_KEY_BYTES)).toString('utf8');
    return { apiKey: value, source: `file:${fromFile}` };
  }
  const ambient = envValue(io, 'NINETWOS_API_KEY');
  if (ambient) return { apiKey: ambient, source: 'env:NINETWOS_API_KEY' };
  return { apiKey: await promptSecret(io, 'NineTwo\'s API key: '), source: 'prompt' };
}

function requestedStorage(io: CliIO, values: ParsedCommand['values']): StorageKind | 'auto' {
  const raw = stringOption(values, 'storage') ?? envValue(io, 'NINETWOS_CREDENTIAL_STORE') ?? 'auto';
  if (raw !== 'auto' && raw !== 'keychain' && raw !== 'file') {
    throw usageError('--storage must be one of: auto, keychain, file.');
  }
  return raw;
}

export async function configureCommand(
  io: CliIO,
  values: ParsedCommand['values'],
): Promise<number> {
  const json = jsonRequested(values);
  const requestedProfile =
    stringOption(values, 'profile') ?? envValue(io, 'NINETWOS_PROFILE');
  const { location, data } = await loadConfig(io, stringOption(values, 'config-dir'));
  const profileName = requestedProfile ?? data.currentProfile ?? 'default';
  const existing = data.profiles[profileName];
  const { apiKey, source } = await readApiKey(io, values);
  if (io.secrets && !io.secrets.includes(apiKey)) io.secrets.push(apiKey);
  const baseUrlOption = stringOption(values, 'base-url') ?? envValue(io, 'NINETWOS_BASE_URL');
  const baseUrl = baseUrlOption
    ? validateBaseUrl(baseUrlOption)
    : existing?.baseUrl;
  const result = await configureCredential({
    io,
    location,
    data,
    profileName,
    apiKey,
    baseUrl,
    storage: requestedStorage(io, values),
  });
  if (result.warning) printWarning(io, result.warning);
  const document = {
    configured: true,
    profile: profileName,
    storage: result.storage,
    source,
    ...(baseUrl ? { base_url: baseUrl } : {}),
  };
  if (json) printJson(io, document);
  else {
    printHuman(
      io,
      `Configured profile "${profileName}" using ${result.storage === 'keychain' ? 'the OS keychain' : 'the 0600 config fallback'}.`,
    );
  }
  return EXIT_CODES.OK;
}

export async function verifyCommand(
  io: CliIO,
  values: ParsedCommand['values'],
): Promise<number> {
  const json = jsonRequested(values);
  const { data } = await loadConfig(io, stringOption(values, 'config-dir'));
  const { name, profile } = selectedProfile(
    data,
    stringOption(values, 'profile') ?? envValue(io, 'NINETWOS_PROFILE'),
  );
  const credentialType = stringOption(values, 'credential-type');
  if (credentialType !== undefined && credentialType !== 'device' && credentialType !== 'inference') {
    throw usageError('--credential-type must be inference or device.');
  }
  const explicitEnvName = stringOption(values, 'api-key-env');
  const explicitEnvValue = explicitEnvName ? envValue(io, explicitEnvName) : undefined;
  const ambientDevice = envValue(io, 'NINETWOS_DEVICE_TOKEN');
  const inferredDevice = explicitEnvValue?.startsWith('ntwd_')
    ? explicitEnvValue
    : !explicitEnvName
      ? ambientDevice
      : undefined;
  let credential: Awaited<ReturnType<typeof resolveCredential>>;
  if (credentialType === 'device' || (credentialType === undefined && inferredDevice)) {
    const deviceToken = credentialType === 'device' ? (explicitEnvValue ?? ambientDevice) : inferredDevice;
    if (!deviceToken || !deviceToken.startsWith('ntwd_')) {
      throw usageError('Device verification requires a valid NINETWOS_DEVICE_TOKEN (or --api-key-env).');
    }
    credential = { apiKey: deviceToken, source: 'environment' as const, profileName: name, profile };
  } else {
    credential = await resolveCredential(io, data, name, profile, explicitEnvName);
    if (credential.apiKey.startsWith('ntwd_')) {
      throw usageError('The selected credential is a device token; pass --credential-type device.');
    }
  }
  if (io.secrets && !io.secrets.includes(credential.apiKey)) {
    io.secrets.push(credential.apiKey);
  }
  const settings = clientSettings(values, 'read');
  const baseUrl =
    stringOption(values, 'base-url') ??
    envValue(io, 'NINETWOS_BASE_URL') ??
    profile?.baseUrl ??
    'https://api.ninetwos.com';
  const client = createClient(io, credential, settings, validateBaseUrl(baseUrl));
  if (credential.apiKey.startsWith('ntwd_')) {
    const agents = await client.agents.list(undefined, {
      timeout: {
        headersTimeoutMs: settings.headersTimeoutMs,
        requestTimeoutMs: settings.requestTimeoutMs,
      },
      retry: {
        maxRetries: settings.maxRetries,
        baseDelayMs: settings.retryBaseDelayMs,
        maxDelayMs: settings.retryMaxDelayMs,
        retryOn429: settings.retryOn429,
        retryOnConnection: settings.retryOnConnection,
      },
    });
    const accountDocument = {
      verified: true,
      profile: name,
      source: credential.source,
      credential_type: 'device',
      agent_count: agents.agents.length,
    };
    if (json) printJson(io, accountDocument, [credential.apiKey]);
    else {
      printHuman(
        io,
        `Device credential verified for profile "${name}" (${credential.source}); ${agents.agents.length} shared agent(s).`,
      );
    }
    return EXIT_CODES.OK;
  }
  const models = await client.models.list({
    timeout: {
      headersTimeoutMs: settings.headersTimeoutMs,
      requestTimeoutMs: settings.requestTimeoutMs,
    },
    retry: {
      maxRetries: settings.maxRetries,
      baseDelayMs: settings.retryBaseDelayMs,
      maxDelayMs: settings.retryMaxDelayMs,
      retryOn429: settings.retryOn429,
      retryOnConnection: settings.retryOnConnection,
    },
  });
  const document = {
    verified: true,
    profile: name,
    source: credential.source,
    model_count: models.data.length,
  };
  if (json) printJson(io, document, [credential.apiKey]);
  else {
    printHuman(
      io,
      `Credential verified for profile "${name}" (${credential.source}); ${models.data.length} discoverable model(s).`,
    );
  }
  return EXIT_CODES.OK;
}

export async function logoutCommand(
  io: CliIO,
  values: ParsedCommand['values'],
): Promise<number> {
  const json = jsonRequested(values);
  const { location, data } = await loadConfig(io, stringOption(values, 'config-dir'));
  const { name, profile } = selectedProfile(
    data,
    stringOption(values, 'profile') ?? envValue(io, 'NINETWOS_PROFILE'),
  );
  const result = await removeStoredCredential(io, name, profile);
  let removed = result.removed;
  if (profile) {
    const update = await removeProfile(io, location, data, name);
    removed = removed || update.removed;
  }
  const document = {
    logged_out: true,
    profile: name,
    storage: result.storage,
    removed,
  };
  if (json) printJson(io, document);
  else {
    printHuman(
      io,
      removed
        ? `Removed stored credentials for profile "${name}".`
        : `No stored credentials existed for profile "${name}".`,
    );
  }
  return EXIT_CODES.OK;
}

export async function authCommand(
  io: CliIO,
  values: ParsedCommand['values'],
  action: string,
): Promise<number> {
  if (action === 'configure') return configureCommand(io, values);
  if (action === 'login') return loginCommand(io, values);
  if (action === 'verify' || action === 'status') return verifyCommand(io, values);
  if (action === 'logout') return logoutCommand(io, values);
  throw usageError('Usage: ninetwos auth configure|login|verify|logout [--profile NAME]');
}

export function parseStorageForTest(raw: string): StorageKind {
  if (raw !== 'file' && raw !== 'keychain') throw inputError('Invalid storage.');
  return raw;
}
