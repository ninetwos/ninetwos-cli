import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}

export type MockResponder = (
  request: RecordedRequest,
  response: ServerResponse,
  server: MockApi,
) => void | Promise<void>;

export function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'private, no-store',
    ...headers,
  });
  response.end(payload);
}

export function errorEnvelope(code: string, message: string, details?: Record<string, unknown>) {
  return { error: { code, message, ...(details ? { details } : {}) } };
}

export function capabilities(options: { context: number; output: number; streaming?: boolean }) {
  return {
    version: '1' as const,
    limits: {
      context_window: {
        profile: options.context,
        serving: options.context + 101,
        effective: options.context,
      },
      max_output_tokens: {
        profile: options.output,
        serving: options.output + 37,
        effective: options.output,
        recommended: options.output,
      },
    },
    features: {
      streaming: options.streaming ?? true,
      cancellation: true,
      execution_lookup: true,
      tool_calls: false,
      reasoning_effort: null,
    },
  };
}

export function model(
  id: string,
  output = 73,
  options: { reasoningEfforts?: string[]; defaultReasoningEffort?: string | null } = {},
) {
  const baseCapabilities = capabilities({ context: 24_680, output });
  return {
    id,
    object: 'model' as const,
    owned_by: 'test',
    capabilities: {
      ...baseCapabilities,
      ...(options.reasoningEfforts !== undefined
        ? { reasoning_efforts: options.reasoningEfforts }
        : {}),
    },
    ...(options.reasoningEfforts !== undefined
      ? { reasoning_efforts: options.reasoningEfforts }
      : {}),
    ...(options.defaultReasoningEffort !== undefined
      ? { default_reasoning_effort: options.defaultReasoningEffort }
      : {}),
  };
}

export function completion(
  request: { model: string; messages?: Array<{ content: string }> },
  options: { id?: string; content?: string; usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } } = {},
) {
  const prompt = request.messages?.at(-1)?.content ?? '';
  return {
    id: options.id ?? '11111111-1111-4111-8111-111111111111',
    object: 'chat.completion' as const,
    created: 1_700_000_000,
    model: request.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: options.content ?? `echo: ${prompt}`,
        },
        finish_reason: 'stop',
      },
    ],
    usage: options.usage ?? { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  };
}

export class MockApi {
  readonly requests: RecordedRequest[] = [];
  responder: MockResponder = (_request, response) => {
    sendJson(response, 404, errorEnvelope('not_found', 'No mock route configured.'));
  };
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });
  private port = 0;

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections?.();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset(): void {
    this.requests.length = 0;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const record: RecordedRequest = {
      method: request.method ?? 'GET',
      path: request.url ?? '/',
      headers: request.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    };
    this.requests.push(record);
    try {
      await this.responder(record, response, this);
    } catch (error) {
      if (!response.headersSent) {
        sendJson(response, 500, errorEnvelope('mock_error', String(error)));
      } else {
        response.destroy();
      }
    }
  }
}
