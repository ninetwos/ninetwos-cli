import type { NinetwosClient } from '@ninetwos-/sdk';
import { stringOption, type ParsedCommand } from './args.js';
import { loadConfig, selectedProfile } from './config.js';
import { envValue } from './io.js';
import { resolveCredential, type ResolvedCredential } from './credentials.js';
import type { CliIO } from './io.js';
import {
  clientSettings,
  createClient,
  resolveBaseUrl,
  type ClientSettings,
} from './sdk.js';

export interface Runtime {
  client: NinetwosClient;
  settings: ClientSettings;
  credential: ResolvedCredential;
  baseUrl: string;
  secrets: string[];
}

export async function createRuntime(
  io: CliIO,
  values: ParsedCommand['values'],
  kind: 'chat' | 'read',
  options: { account?: boolean } = {},
): Promise<Runtime> {
  const { data } = await loadConfig(io, stringOption(values, 'config-dir'));
  const { name, profile } = selectedProfile(
    data,
    stringOption(values, 'profile') ?? envValue(io, 'NINETWOS_PROFILE'),
  );
  const explicitEnv = stringOption(values, 'api-key-env');
  const deviceToken = options.account
    ? explicitEnv
      ? envValue(io, explicitEnv)
      : envValue(io, 'NINETWOS_DEVICE_TOKEN')
    : undefined;
  const credential = deviceToken
    ? { apiKey: deviceToken, source: 'environment' as const, profileName: name, profile }
    : await resolveCredential(
        io,
        data,
        name,
        profile,
        stringOption(values, 'api-key-env'),
      );
  if (io.secrets && !io.secrets.includes(credential.apiKey)) {
    io.secrets.push(credential.apiKey);
  }
  const settings = clientSettings(values, kind);
  const baseUrl = resolveBaseUrl(io, values, credential);
  const client = createClient(io, credential, settings, baseUrl);
  return { client, settings, credential, baseUrl, secrets: [credential.apiKey] };
}

export function requestOptions(settings: ClientSettings): {
  timeout: { headersTimeoutMs: number; requestTimeoutMs: number };
  retry: {
    maxRetries: number;
    baseDelayMs: number;
    maxDelayMs: number;
    retryOn429: boolean;
    retryOnConnection: boolean;
  };
} {
  return {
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
  };
}
