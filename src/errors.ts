import {
  APIError,
  AuthenticationError,
  ConnectionError,
  IdempotencyConflictError,
  InsufficientFundsError,
  InternalServerError,
  InvalidRequestError,
  InvalidResponseError,
  MissingUsageError,
  LocalAbortError,
  NinetwosError,
  NotFoundError,
  OutcomeUnknownError,
  PermissionError,
  RateLimitError,
  ReconciliationRequiredError,
  RequestCancelledError,
  RequestFailedError,
  RequestInProgressError,
  ResponseInterruptedError,
  ServiceUnavailableError,
  StreamInterruptedError,
  TerminalOutcomeError,
  TimeoutError,
} from '@ninetwos-/sdk';
import type { PendingOperation } from '@ninetwos-/sdk';

/** Stable process exit contract. These values are part of the CLI API. */
export const EXIT_CODES = {
  OK: 0,
  UNEXPECTED: 1,
  USAGE: 2,
  AUTHENTICATION: 3,
  PERMISSION: 4,
  NOT_FOUND: 5,
  CONFLICT: 6,
  RATE_LIMIT: 7,
  PAYMENT: 8,
  TIMEOUT: 9,
  SERVICE: 10,
  RECOVERY: 11,
  INPUT: 12,
  INTERRUPTED: 130,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export interface CliErrorOptions {
  code: string;
  exitCode: ExitCode;
  details?: Record<string, unknown>;
  operation?: PendingOperation;
  cause?: unknown;
}

export class CliError extends Error {
  readonly code: string;
  readonly exitCode: ExitCode;
  readonly details: Record<string, unknown> | undefined;
  readonly operation: PendingOperation | undefined;

  constructor(message: string, options: CliErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'CliError';
    this.code = options.code;
    this.exitCode = options.exitCode;
    this.details = options.details;
    this.operation = options.operation;
  }
}

export function usageError(message: string, details?: Record<string, unknown>): CliError {
  return new CliError(message, { code: 'invalid_usage', exitCode: EXIT_CODES.USAGE, details });
}

export function inputError(message: string, details?: Record<string, unknown>): CliError {
  return new CliError(message, { code: 'invalid_input', exitCode: EXIT_CODES.INPUT, details });
}

export function missingApiKey(
  message: string,
  details?: Record<string, unknown>,
): CliError {
  return new CliError(message, {
    code: 'missing_api_key',
    exitCode: EXIT_CODES.AUTHENTICATION,
    details,
  });
}

export function configError(message: string, details?: Record<string, unknown>): CliError {
  return new CliError(message, {
    code: 'invalid_configuration',
    exitCode: EXIT_CODES.INPUT,
    details,
  });
}

function exitForNinetwosError(error: NinetwosError): ExitCode {
  if (error instanceof AuthenticationError || error.code === 'missing_api_key') {
    return EXIT_CODES.AUTHENTICATION;
  }
  if (
    error.code === 'idempotency_key_required' ||
    error.code === 'invalid_stream_options'
  ) {
    return EXIT_CODES.INPUT;
  }
  if (error instanceof PermissionError) return EXIT_CODES.PERMISSION;
  if (error instanceof NotFoundError) return EXIT_CODES.NOT_FOUND;
  if (error instanceof IdempotencyConflictError || error instanceof TerminalOutcomeError) {
    return EXIT_CODES.CONFLICT;
  }
  if (error instanceof RateLimitError) return EXIT_CODES.RATE_LIMIT;
  if (error instanceof InsufficientFundsError) return EXIT_CODES.PAYMENT;
  if (error instanceof TimeoutError) return EXIT_CODES.TIMEOUT;
  if (
    error instanceof RequestInProgressError ||
    error instanceof OutcomeUnknownError ||
    error instanceof ReconciliationRequiredError ||
    error instanceof StreamInterruptedError ||
    error instanceof ResponseInterruptedError ||
    error instanceof InvalidResponseError ||
    error instanceof MissingUsageError
  ) {
    return EXIT_CODES.RECOVERY;
  }
  if (error instanceof LocalAbortError) return EXIT_CODES.INTERRUPTED;
  if (error instanceof InvalidRequestError) return EXIT_CODES.INPUT;
  if (error instanceof RequestFailedError || error instanceof RequestCancelledError) {
    return EXIT_CODES.CONFLICT;
  }
  if (
    error instanceof ServiceUnavailableError ||
    error instanceof InternalServerError ||
    error instanceof ConnectionError
  ) {
    return EXIT_CODES.SERVICE;
  }
  if (error instanceof APIError) {
    switch (error.status) {
      case 400:
      case 413:
      case 422:
        return EXIT_CODES.INPUT;
      case 401:
        return EXIT_CODES.AUTHENTICATION;
      case 402:
        return EXIT_CODES.PAYMENT;
      case 403:
        return EXIT_CODES.PERMISSION;
      case 404:
        return EXIT_CODES.NOT_FOUND;
      case 409:
        return EXIT_CODES.CONFLICT;
      case 429:
        return EXIT_CODES.RATE_LIMIT;
      default:
        return (error.status ?? 0) >= 500 ? EXIT_CODES.SERVICE : EXIT_CODES.UNEXPECTED;
    }
  }
  return EXIT_CODES.UNEXPECTED;
}

export function exitCodeForError(error: unknown): ExitCode {
  if (error instanceof CliError) return error.exitCode;
  if (error instanceof NinetwosError) return exitForNinetwosError(error);
  if (error instanceof TypeError) return EXIT_CODES.INPUT;
  return EXIT_CODES.UNEXPECTED;
}

export function errorCode(error: unknown): string {
  if (error instanceof CliError || error instanceof NinetwosError) return error.code;
  if (error instanceof Error && error.name === 'AbortError') return 'aborted';
  return 'unexpected_error';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'An unexpected error occurred.';
}

export function errorOperation(error: unknown): PendingOperation | undefined {
  if (error instanceof CliError || error instanceof NinetwosError) return error.operation;
  return undefined;
}