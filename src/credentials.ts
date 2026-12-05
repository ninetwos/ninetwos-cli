import {
  EXIT_CODES,
  CliError,
  configError,
} from './errors.js';
import {
  validateApiKey,
  validateProfileName,
  type ConfigData,
  type ConfigLocation,
  type ProfileConfig,
  type StorageKind,
  saveProfile,
} from './config.js';
import { envValue, type CliIO } from './io.js';

interface NativeEntry {
  setPassword(password: string): void;
  getPassword(): string | null;
  deletePassword(): boolean;
}

type NativeEntryConstructor = new (
  service: string,
  account: string,
  options?: { linux?: { store: 'secret-service' } },
) => NativeEntry;

export interface KeychainAdapter {
  readonly name: string;
  setPassword(service: string, account: string, secret: string): Promise<void>;
  getPassword(service: string, account: string): Promise<string | null>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

export class NapiKeychainAdapter implements KeychainAdapter {
  readonly name = 'os-keychain';

  private constructor(private readonly Entry: NativeEntryConstructor) {}

  static async load(io: CliIO): Promise<NapiKeychainAdapter | null> {
    const disabled = envValue(io, 'NINETWOS_DISABLE_KEYCHAIN');
    if (disabled === '1' || disabled?.toLowerCase() === 'true') return null;
    try {
      const module = (await import('@napi-rs/keyring')) as unknown as {
        Entry?: NativeEntryConstructor;
      };
      if (!module.Entry) return null;
      return new NapiKeychainAdapter(module.Entry);
    } catch {
      return null;
    }
  }

  private entry(service: string, account: string): NativeEntry {
    // Pin Linux to Secret Service instead of allowing a silent in-memory
    // kernel-keyutils fallback. macOS and Windows use their native OS store.
    return new this.Entry(service, account, { linux: { store: 'secret-service' } });
  }

  async setPassword(service: string, account: string, secret: string): Promise<void> {
    this.entry(service, account).setPassword(secret);
  }

  async getPassword(service: string, account: string): Promise<string | null> {
    return this.entry(service, account).getPassword();
  }

  async deletePassword(service: string, account: string): Promise<boolean> {
    return this.entry(service, account).deletePassword();
  }
}

export function keychainService(io: CliIO): string {
  return envValue(io, 'NINETWOS_KEYCHAIN_SERVICE') ?? '@ninetwos-/cli';
}

export interface ResolvedCredential {
  apiKey: string;
  source: 'environment' | 'keychain' | 'file';
  profileName: string;
  profile: ProfileConfig | undefined;
}

function missingApiKey(message: string, details?: Record<string, unknown>): CliError {
  return new CliError(message, {
    code: 'missing_api_key',
    exitCode: EXIT_CODES.AUTHENTICATION,
    details,
  });
}

function keychainUnavailable(operation: string, cause?: unknown): CliError {
  return new CliError(
    `The OS keychain is unavailable while trying to ${operation}. Use NINETWOS_API_KEY for headless automation or configure an explicit 0600 file credential with --storage file.`,
    {
      code: 'keychain_unavailable',
      exitCode: EXIT_CODES.INPUT,
      cause,
      details: {
        hint: 'macOS Keychain, Windows Credential Manager, or Linux Secret Service must be available for --storage keychain/auto.',
      },
    },
  );
}

export async function resolveCredential(
  io: CliIO,
  data: ConfigData,
  profileName: string,
  profile: ProfileConfig | undefined,
  explicitEnvName?: string,
): Promise<ResolvedCredential> {
  validateProfileName(profileName);
  if (explicitEnvName) {
    const value = envValue(io, explicitEnvName);
    if (!value) {
      throw missingApiKey(`Environment variable ${explicitEnvName} does not contain an API key.`);
    }
    return {
      apiKey: validateApiKey(value),
      source: 'environment',
      profileName,
      profile,
    };
  }
  const ambient = envValue(io, 'NINETWOS_API_KEY');
  if (ambient) {
    return {
      apiKey: validateApiKey(ambient),
      source: 'environment',
      profileName,
      profile,
    };
  }
  if (!profile) {
    throw missingApiKey(
      `No credential is configured for profile ${profileName}. Run \`ninetwos auth configure\` or set NINETWOS_API_KEY.`,
    );
  }
  if (profile.storage === 'file') {
    if (!profile.apiKey) throw missingApiKey(`Profile ${profileName} has no file credential.`);
    return {
      apiKey: validateApiKey(profile.apiKey),
      source: 'file',
      profileName,
      profile,
    };
  }
  const keychain = await NapiKeychainAdapter.load(io);
  if (!keychain) throw keychainUnavailable('read the credential');
  let secret: string | null;
  try {
    secret = await keychain.getPassword(keychainService(io), profileName);
  } catch (error) {
    throw keychainUnavailable('read the credential', error);
  }
  if (!secret) {
    throw missingApiKey(
      `No OS keychain credential exists for profile ${profileName}. Run \`ninetwos auth configure --profile ${profileName}\`.`,
    );
  }
  return {
    apiKey: validateApiKey(secret),
    source: 'keychain',
    profileName,
    profile,
  };
}

export interface ConfigureCredentialInput {
  io: CliIO;
  location: ConfigLocation;
  data: ConfigData;
  profileName: string;
  apiKey: string;
  baseUrl: string | undefined;
  storage: StorageKind | 'auto';
  keychain?: KeychainAdapter | null;
}

export interface ConfigureCredentialResult {
  data: ConfigData;
  storage: StorageKind;
  warning?: string;
}

export async function configureCredential(
  input: ConfigureCredentialInput,
): Promise<ConfigureCredentialResult> {
  const { io, location, data, profileName, baseUrl } = input;
  validateProfileName(profileName);
  const apiKey = validateApiKey(input.apiKey);
  const existing = data.profiles[profileName];
  let storage: StorageKind;
  let warning: string | undefined;

  if (input.storage === 'file') {
    storage = 'file';
    warning =
      'The API key is stored in the CLI config file with mode 0600. This is an explicit fallback, not encrypted storage; prefer NINETWOS_API_KEY or an OS keychain.';
  } else {
    const keychain = input.keychain === undefined ? await NapiKeychainAdapter.load(io) : input.keychain;
    if (!keychain) {
      if (input.storage === 'keychain') throw keychainUnavailable('store the credential');
      throw keychainUnavailable('store the credential');
    }
    try {
      await keychain.setPassword(keychainService(io), profileName, apiKey);
    } catch (error) {
      throw keychainUnavailable('store the credential', error);
    }
    storage = 'keychain';
  }

  const profile: ProfileConfig = {
    storage,
    ...(baseUrl ? { baseUrl } : {}),
    ...(storage === 'file' ? { apiKey } : {}),
  };
  const next = await saveProfile(io, location, data, profileName, profile);

  // Do not leave a stale OS credential behind after an explicit move to the
  // file backend. Failure to clean an old entry does not expose it, but the
  // user is warned so they can remove it manually.
  if (storage === 'file' && existing?.storage === 'keychain') {
    const keychain = input.keychain === undefined ? await NapiKeychainAdapter.load(io) : input.keychain;
    if (keychain) {
      try {
        await keychain.deletePassword(keychainService(io), profileName);
      } catch {
        warning = `${warning} A previous OS keychain entry could not be removed.`;
      }
    }
  }

  return { data: next, storage, ...(warning ? { warning } : {}) };
}

export async function removeStoredCredential(
  io: CliIO,
  profileName: string,
  profile: ProfileConfig | undefined,
  keychain?: KeychainAdapter | null,
): Promise<{ removed: boolean; storage: StorageKind | 'none' }> {
  if (profile?.storage === 'file') return { removed: true, storage: 'file' };
  if (!profile) {
    const store = keychain === undefined ? await NapiKeychainAdapter.load(io) : keychain;
    if (!store) return { removed: false, storage: 'none' };
    try {
      const removed = await store.deletePassword(keychainService(io), profileName);
      return { removed, storage: removed ? 'keychain' : 'none' };
    } catch {
      return { removed: false, storage: 'none' };
    }
  }
  if (profile.storage === 'keychain') {
    const store = keychain === undefined ? await NapiKeychainAdapter.load(io) : keychain;
    if (!store) throw keychainUnavailable('delete the credential');
    try {
      return {
        removed: await store.deletePassword(keychainService(io), profileName),
        storage: 'keychain',
      };
    } catch (error) {
      throw keychainUnavailable('delete the credential', error);
    }
  }
  return { removed: false, storage: 'none' };
}