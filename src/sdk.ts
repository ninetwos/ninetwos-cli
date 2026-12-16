import {
  NinetwosClient,
  SDK_VERSION,
  recommendedMaxOutputTokens,
  type ChatCompletionRequest,
  type Model,
  type PendingOperation,
} from '@ninetwos-/sdk';
import { integerOption, stringOption, type ParsedCommand } from './args.js';
import { configError, inputError } from './errors.js';
import { readBoundedFile, writePrivateFile } from './input.js';
import type { CliIO } from './io.js';
import { validateBaseUrl } from './config.js';
import { envValue } from './io.js';
import type { ResolvedCredential } from './credentials.js';
import { resolveReasoningEffort as validateReasoningEffort } from './reasoning.js';
import { CLI_VERSION } from './version.js';

export interface ClientSettings {
  requestTimeoutMs: number;
  headersTimeoutMs: number;
  streamIdleTimeoutMs: number;
  recoveryTimeoutMs: number;
  recoveryPollMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  retryOn429: boolean;
  retryOnConnection: boolean;
}

const READ_TIMEOUT = 30_000;
const CHAT_TIMEOUT = 600_000;

function timeoutValue(
  values: ParsedCommand['values'],
  primary: string,
  alias: string | undefined,
  fallback: number,
  max = 3_600_000,
): number {
  const first = integerOption(values, primary, { min: 1, max });
  const second = alias ? integerOption(values, alias, { min: 1, max }) : undefined;
  if (first !== undefined && second !== undefined && first !== second) {
    throw inputError(`--${primary} and --${alias} cannot specify different values.`);
  }
  return first ?? second ?? fallback;
}

export function clientSettings(
  values: ParsedCommand['values'],
  kind: 'chat' | 'read',
): ClientSettings {
  const fallback = kind === 'chat' ? CHAT_TIMEOUT : READ_TIMEOUT;
  const requestTimeoutMs = timeoutValue(values, 'timeout-ms', 'timeout', fallback);
  return {
    requestTimeoutMs,
    headersTimeoutMs: timeoutValue(values, 'headers-timeout-ms', undefined, requestTimeoutMs),
    streamIdleTimeoutMs: timeoutValue(
      values,
      'stream-idle-timeout-ms',
      undefined,
      60_000,
      600_000,
    ),
    recoveryTimeoutMs: timeoutValue(
      values,
      'recovery-timeout-ms',
      undefined,
      30_000,
      300_000,
    ),
    recoveryPollMs: timeoutValue(values, 'recovery-poll-ms', undefined, 250, 60_000),
    maxRetries: integerOption(values, 'max-retries', { min: 0, max: 10 }) ?? 2,
    retryBaseDelayMs:
      integerOption(values, 'retry-base-delay-ms', { min: 0, max: 60_000 }) ?? 250,
    retryMaxDelayMs:
      integerOption(values, 'retry-max-delay-ms', { min: 0, max: 60_000 }) ?? 5_000,
    retryOn429: values['no-retry-429'] !== true,
    retryOnConnection: values['no-retry-connection'] !== true,
  };
}

export function resolveBaseUrl(
  io: CliIO,
  values: ParsedCommand['values'],
  credential: ResolvedCredential,
): string {
  const explicit = stringOption(values, 'base-url');
  const fromEnvironment = envValue(io, 'NINETWOS_BASE_URL');
  const selected = explicit ?? fromEnvironment ?? credential.profile?.baseUrl;
  return selected ? validateBaseUrl(selected) : 'https://api.ninetwos.com';
}

export function createClient(
  io: CliIO,
  credential: ResolvedCredential,
  settings: ClientSettings,
  baseUrl: string,
): NinetwosClient {
  return new NinetwosClient({
    apiKey: credential.apiKey,
    baseUrl,
    timeoutMs: settings.requestTimeoutMs,
    headersTimeoutMs: settings.headersTimeoutMs,
    streamIdleTimeoutMs: settings.streamIdleTimeoutMs,
    retry: {
      maxRetries: settings.maxRetries,
      baseDelayMs: settings.retryBaseDelayMs,
      maxDelayMs: settings.retryMaxDelayMs,
      retryOn429: settings.retryOn429,
      retryOnConnection: settings.retryOnConnection,
    },
    recovery: {
      mode: 'automatic',
      timeoutMs: settings.recoveryTimeoutMs,
      pollIntervalMs: settings.recoveryPollMs,
    },
    userAgent: `@ninetwos-/cli/${CLI_VERSION} @ninetwos-/sdk/${SDK_VERSION} node/${process.versions.node}`,
  });
}

export async function resolveCompletionTokenLimit(
  client: NinetwosClient,
  model: string,
  explicit: number | undefined,
): Promise<{ maxCompletionTokens: number; modelInfo?: Model }> {
  if (explicit !== undefined) {
    if (!Number.isSafeInteger(explicit) || explicit < 1) {
      throw inputError('--max-completion-tokens must be a positive integer.');
    }
    return { maxCompletionTokens: explicit };
  }
  const modelInfo: Model = await client.models.retrieve(model, {
    timeout: { headersTimeoutMs: READ_TIMEOUT, requestTimeoutMs: READ_TIMEOUT },
  });
  const recommended = recommendedMaxOutputTokens(modelInfo);
  if (recommended === null || !Number.isSafeInteger(recommended) || recommended < 1) {
    throw inputError(
      `Model ${model} does not advertise a usable recommended output limit. Pass --max-completion-tokens explicitly.`,
      { model },
    );
  }
  return { maxCompletionTokens: recommended, modelInfo };
}

export function buildChatRequest(input: {
  model: string;
  messages: ChatCompletionRequest['messages'];
  maxCompletionTokens: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  reasoningEffort?: string;
  contextProfile?: string;
  stream?: boolean;
  includeUsage?: boolean;
}): ChatCompletionRequest {
  const request: Record<string, unknown> = {
    model: input.model,
    messages: input.messages,
    max_completion_tokens: input.maxCompletionTokens,
    stream: input.stream ?? false,
  };
  if (input.temperature !== undefined) request.temperature = input.temperature;
  if (input.topP !== undefined) request.top_p = input.topP;
  if (input.stop && input.stop.length > 0) request.stop = input.stop;
  if (input.reasoningEffort !== undefined) request.reasoning_effort = input.reasoningEffort;
  if (input.contextProfile !== undefined) request.context_profile = input.contextProfile;
  if (input.includeUsage !== undefined) {
    request.stream_options = { include_usage: input.includeUsage };
  }
  return request as unknown as ChatCompletionRequest;
}

export interface ResolvedRequestReasoning {
  reasoningEffort?: string;
  /** Present when an explicitly configured effort could not be validated. */
  warning?: string;
}

/**
 * Resolve an explicitly requested reasoning effort. When discovery is
 * unavailable and the caller supplied an explicit effort, preserve the
 * existing explicit-configuration path rather than inventing a capability;
 * the server remains the final authority. If discovery is available but has
 * no reasoning set, or rejects the value, fail explicitly.
 */
export async function resolveRequestReasoning(
  client: NinetwosClient,
  model: string,
  requested: string | undefined,
  modelInfo?: Model,
): Promise<ResolvedRequestReasoning> {
  if (requested === undefined) return {};
  let discovered = modelInfo;
  if (discovered === undefined) {
    try {
      discovered = await client.models.retrieve(model, {
        timeout: { headersTimeoutMs: READ_TIMEOUT, requestTimeoutMs: READ_TIMEOUT },
      });
    } catch (error) {
      return {
        reasoningEffort: requested,
        warning:
          `Model discovery was unavailable for '${model}'; the explicitly configured ` +
          `reasoning effort '${requested}' was sent without client-side capability validation ` +
          `(${error instanceof Error ? error.message : 'unknown error'}).`,
      };
    }
  }
  return { reasoningEffort: validateReasoningEffort(discovered, requested) };
}

export async function loadPendingOperation(
  io: CliIO,
  path: string,
): Promise<PendingOperation> {
  const content = await readBoundedFile(io, path, 1_048_576);
  let state: PendingOperation;
  try {
    state = JSON.parse(content.toString('utf8')) as PendingOperation;
  } catch {
    throw inputError('The operation recovery file is not valid JSON.', { path });
  }
  if (!state || typeof state !== 'object' || state.version !== 1) {
    throw inputError('The operation recovery file is not a supported PendingOperation.');
  }
  return state;
}

export async function savePendingOperation(
  io: CliIO,
  path: string,
  operation: PendingOperation,
  overwrite = false,
): Promise<void> {
  await writePrivateFile(io, path, `${JSON.stringify(operation, null, 2)}\n`, { overwrite });
}

export function validateExplicitBaseUrl(raw: string): string {
  try {
    return validateBaseUrl(raw);
  } catch (error) {
    throw configError(error instanceof Error ? error.message : 'Invalid API base URL.');
  }
}
