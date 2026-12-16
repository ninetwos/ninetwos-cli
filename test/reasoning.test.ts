import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  advertisedReasoningEfforts,
  parseReasoningEffort,
  resolveReasoningEffort,
} from '../src/reasoning.js';
import { isolatedEnv, parseJson, runCli } from './helpers/harness.js';
import { completion, errorEnvelope, MockApi, model, sendJson } from './helpers/mock-api.js';

const api = new MockApi();
const apiKey = 'ntw_test_reasoning_secret';
const requestId = '33333333-3333-4333-8333-333333333333';

before(async () => api.start());
after(async () => api.stop());

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return isolatedEnv({
    NINETWOS_API_KEY: apiKey,
    NINETWOS_BASE_URL: api.origin,
    ...overrides,
  });
}

test('discovery reasoning sets are consumed verbatim, including future identifiers', () => {
  const future = {
    id: 'future-vendor-model-7',
    reasoning_efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'future-tier'],
  };
  assert.deepEqual(advertisedReasoningEfforts(future), future.reasoning_efforts);
  for (const effort of future.reasoning_efforts) {
    assert.equal(resolveReasoningEffort(future, effort), effort);
  }
  assert.equal(parseReasoningEffort('  future-tier  '), 'future-tier');
});

test('missing or unsupported discovery metadata never becomes a universal fallback', () => {
  assert.deepEqual(
    advertisedReasoningEfforts({
      id: 'capabilities-only',
      capabilities: { reasoning_efforts: ['none', 'future-tier'] },
    }),
    ['none', 'future-tier'],
  );
  assert.equal(advertisedReasoningEfforts({ id: 'unknown-model' }), null);
  assert.equal(advertisedReasoningEfforts({ id: 'unknown-model', capabilities: {} }), null);
  assert.deepEqual(advertisedReasoningEfforts({ id: 'no-reasoning', reasoning_efforts: [] }), []);
  assert.throws(
    () => resolveReasoningEffort({ id: 'unknown-model' }, 'medium'),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'invalid_input');
      assert.match(String((error as Error).message), /does not advertise/);
      return true;
    },
  );
  assert.throws(
    () => resolveReasoningEffort({ id: 'limited', reasoning_efforts: ['low', 'high'] }, 'medium'),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'invalid_input');
      assert.match(String((error as Error).message), /does not support reasoning effort 'medium'/);
      return true;
    },
  );
  assert.throws(() => resolveReasoningEffort({ id: 'none', reasoning_efforts: [] }, 'low'));
  assert.throws(() => parseReasoningEffort('bad effort'));
  assert.throws(() => parseReasoningEffort('   '));
});

test('chat sends an arbitrary discovered reasoning effort for an arbitrary model id', async () => {
  const modelId = 'future-vendor-model-7';
  let post: Record<string, unknown> | undefined;
  api.responder = (request, response) => {
    if (request.method === 'GET' && request.path === '/v1/models') {
      sendJson(response, 200, {
        object: 'list',
        data: [
          model(modelId, 41, {
            reasoningEfforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'future-tier'],
            defaultReasoningEffort: 'medium',
          }),
        ],
      });
      return;
    }
    if (request.method === 'POST' && request.path === '/v1/chat/completions') {
      post = JSON.parse(request.body);
      sendJson(response, 200, completion(post as { model: string }, { id: requestId }), {
        'x-request-id': requestId,
      });
      return;
    }
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected'));
  };

  const result = await runCli(
    [
      'completion',
      '--model',
      modelId,
      '--max-completion-tokens',
      '41',
      '--reasoning-effort',
      'future-tier',
      '--json',
      'hello',
    ],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(post?.model, modelId);
  assert.equal(post?.reasoning_effort, 'future-tier');
});

test('chat rejects an unsupported effort and does not dispatch', async () => {
  const modelId = 'limited-model';
  let posts = 0;
  api.responder = (request, response) => {
    if (request.method === 'GET' && request.path === '/v1/models') {
      sendJson(response, 200, {
        object: 'list',
        data: [model(modelId, 41, { reasoningEfforts: ['low', 'high'] })],
      });
      return;
    }
    if (request.method === 'POST') posts += 1;
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected'));
  };

  const result = await runCli(
    [
      'completion',
      '--model',
      modelId,
      '--max-completion-tokens',
      '41',
      '--reasoning-effort',
      'medium',
      '--json',
      'hello',
    ],
    { env: env() },
  );
  assert.equal(result.code, 12);
  assert.match(result.stderr, /does not support reasoning effort 'medium'/);
  assert.equal(posts, 0);
});

test('omitting reasoning effort never fabricates a default from discovery', async () => {
  const modelId = 'defaulted-model';
  let post: Record<string, unknown> | undefined;
  api.responder = (request, response) => {
    if (request.method === 'GET' && request.path === '/v1/models') {
      sendJson(response, 200, {
        object: 'list',
        data: [
          model(modelId, 41, {
            reasoningEfforts: ['low', 'medium', 'high'],
            defaultReasoningEffort: 'medium',
          }),
        ],
      });
      return;
    }
    if (request.method === 'POST') {
      post = JSON.parse(request.body);
      sendJson(response, 200, completion(post as { model: string }), {
        'x-request-id': requestId,
      });
      return;
    }
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected'));
  };

  const result = await runCli(
    ['completion', '--model', modelId, '--json', 'hello'],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal('reasoning_effort' in (post ?? {}), false);
  assert.equal(parseJson(result.stdout).model, modelId);
});