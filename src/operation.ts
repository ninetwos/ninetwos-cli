import {
  canonicalChatRequest,
  canonicalize,
  IdempotencyConflictError,
  payloadDigest,
  type ChatCompletionRequest,
  type NinetwosClient,
} from '@ninetwos-/sdk';

export interface ModelOperationOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
}

interface MutableOperation {
  request: Record<string, unknown>;
  canonicalPayload: string;
  payloadDigest: string;
  readonly idempotencyKey: string;
}

type OperationClient = Pick<NinetwosClient, 'chat'> & {
  _getOperation?: (idempotencyKey: string) => MutableOperation | undefined;
};

function conflict(key: string, existing: string, attempted: string): IdempotencyConflictError {
  return new IdempotencyConflictError(
    'This idempotency key was already used with a different canonical payload.',
    {
      code: 'idempotency_conflict',
      idempotencyKey: key,
      existingPayloadDigest: existing,
      attemptedPayloadDigest: attempted,
    },
  );
}

/**
 * Create an SDK operation for a model-defined reasoning effort.
 *
 * The SDK's canonical request validator pins reasoning_effort to the small
 * union it was released with. That makes a model-discovered value such as
 * `none`, `minimal`, `max`, or a future identifier impossible to send even
 * though the server and the discovery projection are authoritative. Validate
 * every other request field through the SDK, add the caller-selected effort
 * to the canonical payload, and keep the operation/idempotency behavior.
 *
 * This helper is only used when reasoning_effort is present; the ordinary
 * path remains the SDK's own operation construction.
 */
export function createModelOperation(
  client: NinetwosClient,
  request: ChatCompletionRequest,
  options: ModelOperationOptions = {},
): ReturnType<NinetwosClient['chat']['completions']['operation']> {
  const requested = (request as { reasoning_effort?: unknown }).reasoning_effort;
  if (typeof requested !== 'string') {
    return client.chat.completions.operation(request, options);
  }

  const { reasoning_effort: _ignored, ...withoutReasoning } = request as unknown as Record<
    string,
    unknown
  >;
  const base = canonicalChatRequest(withoutReasoning as unknown as ChatCompletionRequest);
  const canonicalRequest = {
    ...(base.request as unknown as Record<string, unknown>),
    reasoning_effort: requested,
  };
  const canonicalPayload = canonicalize(canonicalRequest);
  const digest = payloadDigest(canonicalPayload);

  const operationClient = client as unknown as OperationClient;
  if (options.idempotencyKey !== undefined) {
    const existing = operationClient._getOperation?.(options.idempotencyKey);
    if (existing) {
      if (existing.payloadDigest !== digest) {
        throw conflict(options.idempotencyKey, existing.payloadDigest, digest);
      }
      return existing as unknown as ReturnType<
        NinetwosClient['chat']['completions']['operation']
      >;
    }
  }

  const operation = client.chat.completions.operation(
    withoutReasoning as unknown as ChatCompletionRequest,
    options,
  );
  const mutable = operation as unknown as MutableOperation;
  mutable.request = canonicalRequest;
  mutable.canonicalPayload = canonicalPayload;
  mutable.payloadDigest = digest;
  return operation;
}