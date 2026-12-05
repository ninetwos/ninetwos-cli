import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalChatRequest } from '@ninetwos-/sdk';
import { isolatedEnv, parseJson, runCli, tempDirectory } from './helpers/harness.js';
import {
  completion,
  errorEnvelope,
  MockApi,
  model,
  sendJson,
} from './helpers/mock-api.js';

const api = new MockApi();
const apiKey = 'ntw_test_core_secret';
const requestId = '22222222-2222-4222-8222-222222222222';

before(async () => api.start());
after(async () => api.stop());
beforeEach(() => api.reset());

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return isolatedEnv({
    NINETWOS_API_KEY: apiKey,
    NINETWOS_BASE_URL: api.origin,
    ...overrides,
  });
}

function chatResponder(content = 'mock response') {
  return (request: { method: string; path: string; body: string }, response: any) => {
    if (request.method === 'GET' && request.path === '/v1/models') {
      sendJson(response, 200, { object: 'list', data: [model('dynamic-model', 73)] });
      return;
    }
    if (request.method === 'POST' && request.path === '/v1/chat/completions') {
      const body = JSON.parse(request.body);
      sendJson(response, 200, completion(body, { id: requestId, content }), {
        'x-request-id': requestId,
      });
      return;
    }
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected route'));
  };
}

test('models list and retrieve expose dynamic capabilities as JSON', async () => {
  api.responder = (request, response) => {
    assert.equal(request.path, '/v1/models');
    sendJson(response, 200, {
      object: 'list',
      data: [model('dynamic-model', 73), model('second-model', 19)],
    });
  };
  const list = await runCli(['models', 'list', '--json'], { env: env() });
  assert.equal(list.code, 0, list.stderr);
  const parsed = parseJson(list.stdout);
  assert.equal(parsed.data[0].id, 'dynamic-model');
  assert.equal(parsed.data[0].capabilities.limits.max_output_tokens.recommended, 73);
  assert.equal(parsed.data[0].capabilities.limits.context_window.effective, 24_680);

  const retrieved = await runCli(['models', 'retrieve', 'second-model', '--json'], { env: env() });
  assert.equal(retrieved.code, 0, retrieved.stderr);
  assert.equal(parseJson(retrieved.stdout).capabilities.limits.max_output_tokens.recommended, 19);
});

test('chat uses caller-selected model and dynamic recommended output limit', async () => {
  let post: { body: any; key: string | undefined } | undefined;
  api.responder = (request, response) => {
    if (request.method === 'GET' && request.path === '/v1/models') {
      sendJson(response, 200, { object: 'list', data: [model('dynamic-model', 73)] });
      return;
    }
    if (request.method === 'POST') {
      post = {
        body: JSON.parse(request.body),
        key: request.headers['idempotency-key'] as string | undefined,
      };
      sendJson(response, 200, completion(JSON.parse(request.body), { content: 'dynamic ok' }), {
        'x-request-id': requestId,
      });
      return;
    }
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected'));
  };
  const result = await runCli(
    ['completion', '--model', 'dynamic-model', '--idempotency-key', 'caller-key', '--json', 'hello'],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(parseJson(result.stdout).choices[0].message.content, 'dynamic ok');
  assert.equal(post?.body.model, 'dynamic-model');
  assert.equal(post?.body.max_completion_tokens, 73);
  assert.equal(post?.body.stream, false);
  assert.equal(post?.key, 'caller-key');
});

test('explicit output limit is sent without a discovery request', async () => {
  let getCount = 0;
  let sentMax = 0;
  api.responder = (request, response) => {
    if (request.method === 'GET') getCount += 1;
    const body = JSON.parse(request.body || '{}');
    sentMax = body.max_completion_tokens;
    sendJson(response, 200, completion(body, { content: 'explicit' }), {
      'x-request-id': requestId,
    });
  };
  const result = await runCli(
    ['chat', '--model', 'chosen-model', '--max-completion-tokens', '19', 'hi'],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(sentMax, 19);
  assert.equal(getCount, 0);
  assert.equal(result.stdout, 'explicit\n');
});

test('completion reads piped stdin as the user message', async () => {
  let sent = '';
  api.responder = (request, response) => {
    const body = JSON.parse(request.body);
    sent = body.messages.at(-1).content;
    sendJson(response, 200, completion(body, { content: 'stdin ok' }));
  };
  const result = await runCli(
    ['completion', '--model', 'stdin-model', '--max-completion-tokens', '9'],
    { env: env(), input: 'from stdin\n' },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(sent, 'from stdin\n');
});

test('streaming completion writes text and JSON uses the final authoritative completion', async () => {
  const bodies: any[] = [];
  api.responder = (request, response) => {
    const body = JSON.parse(request.body);
    bodies.push(body);
    const id = '66666666-6666-4666-8666-666666666666';
    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) =>
      `data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`;
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'x-request-id': id,
    });
    response.write(chunk({ role: 'assistant', content: 'Hel' }));
    response.write(chunk({ content: 'lo' }, 'stop'));
    response.write(
      `data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model,
        choices: [],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      })}\n\n`,
    );
    response.end('data: [DONE]\n\n');
  };
  const human = await runCli(
    [
      'completion',
      '--model',
      'stream-model',
      '--max-completion-tokens',
      '5',
      '--stream',
      'stream please',
    ],
    { env: env() },
  );
  assert.equal(human.code, 0, human.stderr);
  assert.equal(human.stdout, 'Hello\n');
  assert.equal(bodies[0].stream, true);
  assert.deepEqual(bodies[0].stream_options, { include_usage: true });

  const json = await runCli(
    [
      'completion',
      '--model',
      'stream-model',
      '--max-completion-tokens',
      '5',
      '--stream',
      '--json',
      'stream please',
    ],
    { env: env() },
  );
  assert.equal(json.code, 0, json.stderr);
  const parsed = parseJson(json.stdout);
  assert.equal(parsed.choices[0].message.content, 'Hello');
  assert.deepEqual(parsed.usage, { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
});

test('streaming JSON replay is surfaced as a completed replay and printed', async () => {
  let posts = 0;
  api.responder = (request, response) => {
    posts += 1;
    const body = JSON.parse(request.body);
    assert.equal(body.stream, true);
    sendJson(
      response,
      200,
      completion(body, { id: requestId, content: 'stored replay text' }),
      { 'x-request-id': requestId, 'content-type': 'application/json' },
    );
  };
  const human = await runCli(
    [
      'completion',
      '--model',
      'replay-model',
      '--max-completion-tokens',
      '9',
      '--stream',
      '--idempotency-key',
      'json-replay-key',
      'replay this',
    ],
    { env: env() },
  );
  assert.equal(human.code, 0, human.stderr);
  assert.equal(human.stdout, 'stored replay text\n');

  const json = await runCli(
    [
      'completion',
      '--model',
      'replay-model',
      '--max-completion-tokens',
      '9',
      '--stream',
      '--idempotency-key',
      'json-replay-key',
      '--json',
      'replay this',
    ],
    { env: env() },
  );
  assert.equal(json.code, 0, json.stderr);
  const parsed = parseJson(json.stdout);
  assert.equal(parsed.choices[0].message.content, 'stored replay text');
  assert.equal(parsed.replay.replayed, true);
  assert.equal(parsed.replay.transport, 'json');
  assert.equal(parsed.replay.requestId, requestId);
  assert.equal(posts, 2);
});

test('strict SDK structural validation rejects invalid input before network', async () => {
  const result = await runCli(
    [
      'completion',
      '--model',
      'strict-model',
      '--max-completion-tokens',
      '5',
      '--stop',
      'a',
      '--stop',
      'b',
      '--stop',
      'c',
      '--stop',
      'd',
      '--stop',
      'e',
      '--json',
      'invalid stop count',
    ],
    { env: env() },
  );
  assert.equal(result.code, 12, result.stderr);
  assert.equal(parseJson(result.stderr).error.code, 'invalid_stop');
  assert.equal(api.requests.length, 0);
});

test('safe 429 retries preserve caller idempotency key and canonical body', async () => {
  const posts: Array<{ key: string; body: string }> = [];
  api.responder = (request, response) => {
    posts.push({
      key: request.headers['idempotency-key'] as string,
      body: request.body,
    });
    if (posts.length === 1) {
      sendJson(response, 429, errorEnvelope('rate_limit_exceeded', 'slow down'), {
        'retry-after': '0',
      });
      return;
    }
    sendJson(response, 200, completion(JSON.parse(request.body), { content: 'after retry' }), {
      'x-request-id': requestId,
    });
  };
  const result = await runCli(
    [
      'completion',
      '--model',
      'retry-model',
      '--max-completion-tokens',
      '17',
      '--idempotency-key',
      'same-logical-key',
      '--max-retries',
      '2',
      '--retry-base-delay-ms',
      '1',
      '--json',
      'retry this',
    ],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(parseJson(result.stdout).choices[0].message.content, 'after retry');
});

test('ambiguous disconnect recovers via same-key replay without redispatch', async () => {
  const posts: Array<{ key: string; body: string }> = [];
  api.responder = (request, response) => {
    posts.push({
      key: request.headers['idempotency-key'] as string,
      body: request.body,
    });
    if (posts.length === 1) {
      response.socket?.destroy();
      return;
    }
    sendJson(response, 200, completion(JSON.parse(request.body), { content: 'recovered' }), {
      'x-request-id': requestId,
    });
  };
  const result = await runCli(
    [
      'completion',
      '--model',
      'recover-model',
      '--max-completion-tokens',
      '13',
      '--idempotency-key',
      'recover-key',
      '--recovery-timeout-ms',
      '2000',
      '--recovery-poll-ms',
      '10',
      '--json',
      'recover this',
    ],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(parseJson(result.stdout).choices[0].message.content, 'recovered');
});

test('operation file exists before dispatch and is updated with request identity', async () => {
  const directory = tempDirectory();
  const operationPath = join(directory, 'pending.json');
  let existedDuringDispatch = false;
  api.responder = (request, response) => {
    existedDuringDispatch = existsSync(operationPath);
    sendJson(response, 200, completion(JSON.parse(request.body), { content: 'persisted' }), {
      'x-request-id': requestId,
    });
  };
  const result = await runCli(
    [
      'completion',
      '--model',
      'persist-model',
      '--max-completion-tokens',
      '11',
      '--idempotency-key',
      'persist-key',
      '--operation-file',
      operationPath,
      'persist me',
    ],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(existedDuringDispatch, true);
  const pending = parseJson(readFileSync(operationPath, 'utf8'));
  assert.equal(pending.idempotencyKey, 'persist-key');
  assert.equal(pending.requestId, requestId);
  if (process.platform !== 'win32') {
    assert.equal(statSync(operationPath).mode & 0o777, 0o600);
  }
});

test('operations recover restores status then replays the same canonical payload', async () => {
  const directory = tempDirectory();
  const operationPath = join(directory, 'restore.json');
  const request = {
    model: 'restored-model',
    messages: [{ role: 'user' as const, content: 'restore me' }],
    max_completion_tokens: 23,
    stream: false,
  };
  const canonical = canonicalChatRequest(request);
  const pending = {
    version: 1,
    id: '33333333-3333-4333-8333-333333333333',
    idempotencyKey: 'restored-key',
    canonicalPayload: canonical.canonicalPayload,
    payloadDigest: canonical.payloadDigest,
    requestId,
    createdAt: new Date().toISOString(),
    reason: 'outcome_unknown',
    lastStatus: 'processing',
  };
  writeFileSync(operationPath, JSON.stringify(pending), { mode: 0o600 });
  const posts: Array<{ key: string; body: string }> = [];
  api.responder = (request, response) => {
    if (request.method === 'GET' && request.path === `/v1/requests/${requestId}`) {
      sendJson(response, 200, {
        id: requestId,
        status: 'completed',
        status_detail: 'done',
        input_tokens: 3,
        output_tokens: 2,
        finish_reason: 'stop',
        dispatched_at: null,
        first_token_at: null,
        completed_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      });
      return;
    }
    if (request.method === 'POST') {
      posts.push({ key: request.headers['idempotency-key'] as string, body: request.body });
      sendJson(response, 200, completion(JSON.parse(request.body), { content: 'restored result' }), {
        'x-request-id': requestId,
      });
      return;
    }
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected'));
  };
  const result = await runCli(['operations', 'recover', operationPath, '--json'], {
    env: env(),
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(parseJson(result.stdout).choices[0].message.content, 'restored result');
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.key, 'restored-key');
  assert.equal(posts[0]?.body, canonical.canonicalPayload);

  const resumed = await runCli(['completion', '--resume', operationPath, '--json'], {
    env: env(),
  });
  assert.equal(resumed.code, 0, resumed.stderr);
});

test('usage and request status commands return server-authoritative data', async () => {
  api.responder = (request, response) => {
    if (request.path.startsWith('/v1/usage')) {
      const url = new URL(request.path, api.origin);
      assert.equal(url.searchParams.get('from'), '2026-01-01');
      assert.equal(url.searchParams.get('to'), '2026-01-31');
      assert.equal(url.searchParams.get('key'), 'credential-id');
      sendJson(response, 200, {
        object: 'list',
        summary: {
          requests: 1,
          input_tokens: 3,
          output_tokens: 2,
          measured: 1,
          errors: 0,
          completed: 1,
          cancelled: 0,
          infrastructure_failures: 0,
        },
        data: [],
      });
      return;
    }
    if (request.path === `/v1/requests/${requestId}`) {
      sendJson(response, 200, {
        id: requestId,
        status: 'processing',
        status_detail: 'working',
        input_tokens: null,
        output_tokens: null,
        finish_reason: null,
        dispatched_at: null,
        first_token_at: null,
        completed_at: null,
        created_at: new Date().toISOString(),
      });
      return;
    }
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected'));
  };
  const usage = await runCli(
    [
      'usage',
      'list',
      '--from',
      '2026-01-01',
      '--to',
      '2026-01-31',
      '--key',
      'credential-id',
      '--json',
    ],
    { env: env() },
  );
  assert.equal(usage.code, 0, usage.stderr);
  assert.equal(parseJson(usage.stdout).summary.requests, 1);

  const status = await runCli(['requests', 'status', requestId, '--json'], { env: env() });
  assert.equal(status.code, 0, status.stderr);
  assert.equal(parseJson(status.stdout).status, 'processing');
});

test('requires-review recovery state maps to recovery exit and persists an owner-only artifact', async () => {
  const directory = tempDirectory();
  const recoveryPath = join(directory, 'recovery.json');
  let posts = 0;
  api.responder = (request, response) => {
    if (request.method === 'GET' && request.path === `/v1/requests/${requestId}`) {
      sendJson(response, 200, {
        id: requestId,
        status: 'requires_review',
        status_detail: 'manual reconciliation required',
        input_tokens: null,
        output_tokens: null,
        finish_reason: null,
        dispatched_at: null,
        first_token_at: null,
        completed_at: null,
        created_at: new Date().toISOString(),
      });
      return;
    }
    posts += 1;
    sendJson(
      response,
      409,
      errorEnvelope('execution_in_progress', 'still in progress'),
      { 'x-request-id': requestId },
    );
  };
  const result = await runCli(
    [
      'completion',
      '--model',
      'review-required-model',
      '--max-completion-tokens',
      '7',
      '--idempotency-key',
      'review-required-key',
      '--recovery-timeout-ms',
      '1000',
      '--recovery-poll-ms',
      '10',
      '--recovery-file',
      recoveryPath,
      '--json',
      'needs review',
    ],
    { env: env() },
  );
  assert.equal(result.code, 11, result.stderr);
  const error = parseJson(result.stderr).error;
  assert.equal(error.code, 'reconciliation_required');
  assert.equal(error.operation.idempotencyKey, 'review-required-key');
  assert.equal(error.operation.requestId, requestId);
  assert.equal(posts >= 1, true);
  const persisted = parseJson(readFileSync(recoveryPath, 'utf8'));
  assert.equal(persisted.idempotencyKey, 'review-required-key');
  if (process.platform !== 'win32') {
    assert.equal(statSync(recoveryPath).mode & 0o777, 0o600);
  }
});

test('invalid caller idempotency key is rejected before network', async () => {
  const result = await runCli(
    [
      'completion',
      '--model',
      'invalid-key-model',
      '--max-completion-tokens',
      '5',
      '--idempotency-key',
      'not a valid key',
      '--json',
      'hello',
    ],
    { env: env() },
  );
  assert.equal(result.code, 12, result.stderr);
  assert.equal(parseJson(result.stderr).error.code, 'idempotency_key_required');
  assert.equal(api.requests.length, 0);
});

test('deterministic exit codes cover usage, auth, errors, conflicts and timeout', async () => {
  const missingAuth = await runCli(['models', 'list', '--json'], {
    env: env({ NINETWOS_API_KEY: '' }),
  });
  assert.equal(missingAuth.code, 3);
  assert.equal(parseJson(missingAuth.stderr).error.code, 'missing_api_key');

  const unknown = await runCli(['not-a-command'], { env: env() });
  assert.equal(unknown.code, 2);

  const cases: Array<{ status: number; body: unknown; expected: number }> = [
    { status: 401, body: errorEnvelope('invalid_key', 'bad key'), expected: 3 },
    { status: 403, body: errorEnvelope('forbidden', 'denied'), expected: 4 },
    { status: 404, body: errorEnvelope('not_found', 'absent'), expected: 5 },
    { status: 402, body: errorEnvelope('insufficient_funds', 'funds'), expected: 8 },
    { status: 400, body: errorEnvelope('invalid_request', 'bad'), expected: 12 },
    { status: 503, body: errorEnvelope('service_unavailable', 'down'), expected: 10 },
  ];
  for (const entry of cases) {
    api.responder = (_request, response) => sendJson(response, entry.status, entry.body);
    const result = await runCli(['models', 'list', '--json'], { env: env() });
    assert.equal(result.code, entry.expected, `${entry.status}: ${result.stderr}`);
    assert.equal(parseJson(result.stderr).error.exit_code, entry.expected);
  }

  api.responder = (_request, response) =>
    sendJson(response, 409, errorEnvelope('idempotency_conflict', 'different payload'));
  const conflict = await runCli(
    [
      'completion',
      '--model',
      'conflict-model',
      '--max-completion-tokens',
      '5',
      '--idempotency-key',
      'conflict-key',
      '--json',
      'conflict',
    ],
    { env: env() },
  );
  assert.equal(conflict.code, 6);
  assert.equal(parseJson(conflict.stderr).error.code, 'idempotency_conflict');

  api.responder = (_request, response) =>
    sendJson(response, 429, errorEnvelope('rate_limit_exceeded', 'limited'));
  const limited = await runCli(
    [
      'completion',
      '--model',
      'limited-model',
      '--max-completion-tokens',
      '5',
      '--max-retries',
      '0',
      '--json',
      'limited',
    ],
    { env: env() },
  );
  assert.equal(limited.code, 7);

  api.responder = () => {
    // Leave the response pending until the CLI's explicit timeout fires.
  };
  const timeout = await runCli(
    ['models', 'list', '--timeout-ms', '30', '--max-retries', '0', '--json'],
    { env: env() },
  );
  assert.equal(timeout.code, 9, timeout.stderr);
});
