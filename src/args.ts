import { parseArgs } from 'node:util';
import { usageError } from './errors.js';

export interface ParsedCommand {
  positionals: string[];
  values: Record<string, string | boolean | string[] | undefined>;
}

const OPTIONS = {
  json: { type: 'boolean' },
  output: { type: 'string' },
  profile: { type: 'string', short: 'p' },
  'base-url': { type: 'string' },
  'api-key-env': { type: 'string' },
  'credential-type': { type: 'string' },
  'config-dir': { type: 'string' },
  'timeout-ms': { type: 'string' },
  timeout: { type: 'string' },
  'headers-timeout-ms': { type: 'string' },
  'stream-idle-timeout-ms': { type: 'string' },
  'recovery-timeout-ms': { type: 'string' },
  'recovery-poll-ms': { type: 'string' },
  'max-retries': { type: 'string' },
  'retry-base-delay-ms': { type: 'string' },
  'retry-max-delay-ms': { type: 'string' },
  'no-retry-429': { type: 'boolean' },
  'no-retry-connection': { type: 'boolean' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },

  'api-key-stdin': { type: 'boolean' },
  'no-browser': { type: 'boolean' },
  'device-name': { type: 'string' },
  scopes: { type: 'string' },
  'organization-id': { type: 'string' },
  'project-id': { type: 'string' },
  'api-key-file': { type: 'string' },
  storage: { type: 'string' },
  force: { type: 'boolean' },

  agent: { type: 'string' },
  library: { type: 'string' },
  'expected-version': { type: 'string' },
  lifecycle: { type: 'string' },
  'execution-location': { type: 'string' },
  'context-profile': { type: 'string' },
  slug: { type: 'string' },

  model: { type: 'string', short: 'm' },
  system: { type: 'string', short: 's' },
  prompt: { type: 'string' },
  file: { type: 'string', multiple: true, short: 'f' },
  content: { type: 'string', multiple: true },
  label: { type: 'string', multiple: true },
  'max-completion-tokens': { type: 'string' },
  temperature: { type: 'string' },
  'top-p': { type: 'string' },
  stop: { type: 'string', multiple: true },
  'reasoning-effort': { type: 'string' },
  stream: { type: 'boolean' },
  'no-stream': { type: 'boolean' },
  'include-usage': { type: 'boolean' },
  'show-usage': { type: 'boolean' },
  interactive: { type: 'boolean' },
  'no-interactive': { type: 'boolean' },
  'idempotency-key': { type: 'string' },
  'operation-file': { type: 'string' },
  'recovery-file': { type: 'string' },
  resume: { type: 'string' },

  from: { type: 'string' },
  to: { type: 'string' },
  key: { type: 'string' },

  operation: { type: 'string' },
  'max-file-bytes': { type: 'string' },
  'max-total-bytes': { type: 'string' },
  format: { type: 'string' },
} as const;

export function parseCommand(args: string[]): ParsedCommand {
  try {
    const parsed = parseArgs({
      args,
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
    return {
      positionals: parsed.positionals,
      values: parsed.values as Record<string, string | boolean | string[] | undefined>,
    };
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : 'Invalid command line.', {
      hint: 'Run `ninetwos --help` for usage.',
    });
  }
}

export function stringOption(
  values: ParsedCommand['values'],
  name: string,
): string | undefined {
  const value = values[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw usageError(`--${name} requires one value.`);
  return value;
}

export function booleanOption(
  values: ParsedCommand['values'],
  name: string,
): boolean | undefined {
  const value = values[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw usageError(`--${name} does not take a value.`);
  return value;
}

export function stringListOption(
  values: ParsedCommand['values'],
  name: string,
): string[] {
  const value = values[name];
  if (value === undefined) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) return value;
  throw usageError(`--${name} requires string values.`);
}

export function integerOption(
  values: ParsedCommand['values'],
  name: string,
  bounds: { min: number; max: number },
): number | undefined {
  const raw = stringOption(values, name);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw usageError(`--${name} must be an integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < bounds.min || value > bounds.max) {
    throw usageError(`--${name} must be between ${bounds.min} and ${bounds.max}.`);
  }
  return value;
}

export function numberOption(
  values: ParsedCommand['values'],
  name: string,
  bounds: { min: number; max: number },
): number | undefined {
  const raw = stringOption(values, name);
  if (raw === undefined) return undefined;
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) {
    throw usageError(`--${name} must be a number.`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < bounds.min || value > bounds.max) {
    throw usageError(`--${name} must be between ${bounds.min} and ${bounds.max}.`);
  }
  return value;
}

export function jsonRequested(values: ParsedCommand['values']): boolean {
  const output = stringOption(values, 'output');
  if (output !== undefined && output !== 'json' && output !== 'text') {
    throw usageError('--output must be `json` or `text`.');
  }
  if (booleanOption(values, 'json') && output === 'text') {
    throw usageError('--json cannot be combined with --output text.');
  }
  return booleanOption(values, 'json') === true || output === 'json';
}

export function assertNoUnexpectedPositionals(
  positionals: string[],
  allowed: number,
  usage: string,
): void {
  if (positionals.length > allowed) {
    throw usageError(`Unexpected argument: ${positionals[allowed]}`, { hint: usage });
  }
}
