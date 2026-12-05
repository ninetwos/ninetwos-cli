import { APIError, NinetwosError } from '@ninetwos-/sdk';
import {
  errorCode,
  errorOperation,
  exitCodeForError,
  errorMessage,
  type CliError,
} from './errors.js';
import { redactText, redactValue, truncate } from './redact.js';
import { writeLine, type CliIO } from './io.js';

export interface OutputOptions {
  json: boolean;
  secrets?: readonly string[];
}

export function printJson(io: CliIO, value: unknown, secrets: readonly string[] = []): void {
  writeLine(io.stdout, JSON.stringify(redactValue(value, secrets), null, 2));
}

export function printJsonLine(io: CliIO, value: unknown, secrets: readonly string[] = []): void {
  writeLine(io.stdout, JSON.stringify(redactValue(value, secrets)));
}

export function printHuman(io: CliIO, text: string): void {
  writeLine(io.stdout, text);
}

export function printWarning(io: CliIO, text: string, secrets: readonly string[] = []): void {
  writeLine(io.stderr, `warning: ${redactText(text, secrets)}`);
}

export function errorDocument(
  error: unknown,
  secrets: readonly string[] = [],
): Record<string, unknown> {
  const code = errorCode(error);
  const message = truncate(redactText(errorMessage(error), secrets));
  const document: Record<string, unknown> = {
    error: {
      code,
      message,
      exit_code: exitCodeForError(error),
      ...(error instanceof NinetwosError && error.requestId
        ? { request_id: redactText(error.requestId, secrets) }
        : {}),
      ...(error instanceof APIError && error.retryClass
        ? { retry_class: error.retryClass }
        : {}),
      ...((error as { retryable?: unknown }).retryable === true ? { retryable: true } : {}),
    },
  };
  const details =
    error instanceof NinetwosError || (error as { name?: string }).name === 'CliError'
      ? (error as { details?: Record<string, unknown> }).details
      : undefined;
  if (details) {
    (document.error as Record<string, unknown>).details = redactValue(details, secrets);
  }
  const operation = errorOperation(error);
  if (operation) {
    // Include complete portable state so an automation caller can persist and
    // restore it. Never include the API key or request headers.
    (document.error as Record<string, unknown>).operation = operation;
  }
  return document;
}

export function printError(
  io: CliIO,
  error: unknown,
  options: OutputOptions,
): void {
  const secrets = options.secrets ?? [];
  if (options.json) {
    writeLine(io.stderr, JSON.stringify(redactValue(errorDocument(error, secrets), secrets), null, 2));
    return;
  }
  const code = errorCode(error);
  const message = truncate(redactText(errorMessage(error), secrets));
  writeLine(io.stderr, `error [${code}]: ${message}`);
  const operation = errorOperation(error);
  if (operation) {
    writeLine(io.stderr, `request id: ${operation.requestId ?? 'unknown'}`);
    writeLine(io.stderr, `idempotency key: ${operation.idempotencyKey}`);
    writeLine(
      io.stderr,
      'Recovery state is available. Re-run with --operation-file <path> to persist it, or use --json to emit it.',
    );
  }
  if (error instanceof NinetwosError && error.code === 'idempotency_conflict') {
    writeLine(
      io.stderr,
      'The same idempotency key cannot be reused with a different payload. Use a new key for a new logical operation.',
    );
  }
}

export function printCliErrorHint(io: CliIO, error: CliError): void {
  const hint = error.details?.hint;
  if (typeof hint === 'string') writeLine(io.stderr, hint);
}