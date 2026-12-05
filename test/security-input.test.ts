import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolatedEnv, parseJson, runCli, tempDirectory } from './helpers/harness.js';
import { completion, errorEnvelope, MockApi, sendJson } from './helpers/mock-api.js';

const api = new MockApi();
before(async () => api.start());
after(async () => api.stop());
beforeEach(() => api.reset());

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return isolatedEnv({
    NINETWOS_API_KEY: 'ntw_review_test_key',
    NINETWOS_BASE_URL: api.origin,
    ...overrides,
  });
}

function reviewResponse(request: { body: string }, response: any) {
  sendJson(
    response,
    200,
    completion(JSON.parse(request.body), {
      id: '44444444-4444-4444-8444-444444444444',
      content: '{"summary":"review complete","findings":[]}',
    }),
  );
}

test('security review sends only explicitly named files and content', async () => {
  const directory = tempDirectory();
  const explicitFile = join(directory, 'explicit.ts');
  const decoyFile = join(directory, 'decoy.ts');
  writeFileSync(explicitFile, 'export const explicitInput = true;\n');
  writeFileSync(decoyFile, 'export const DECOY_MUST_NOT_BE_SENT = true;\n');
  let sentMessages: Array<{ role: string; content: string }> = [];
  api.responder = (request, response) => {
    if (request.method === 'POST') {
      sentMessages = JSON.parse(request.body).messages;
      reviewResponse(request, response);
      return;
    }
    sendJson(response, 404, errorEnvelope('not_found', 'unexpected'));
  };
  const result = await runCli(
    [
      'security',
      'review',
      '--model',
      'review-model',
      '--max-completion-tokens',
      '31',
      '--file',
      explicitFile,
      '--content',
      'additional caller-provided snippet',
      '--label',
      'snippet',
      '--format',
      'json',
      '--json',
    ],
    { env: env() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(parseJson(result.stdout).choices[0].message.content.includes('review complete'), true);
  const allContent = sentMessages.map((message) => message.content).join('\n');
  assert.equal(allContent.includes('explicitInput'), true);
  assert.equal(allContent.includes('additional caller-provided snippet'), true);
  assert.equal(allContent.includes('DECOY_MUST_NOT_BE_SENT'), false);
  assert.equal(sentMessages[0]?.role, 'system');
  assert.match(sentMessages[0]?.content ?? '', /no tools/i);
});

test('review accepts explicit positional files and piped stdin but no other files', async () => {
  const directory = tempDirectory();
  const file = join(directory, 'one.c');
  writeFileSync(file, 'int explicit_file;\n');
  let sent = '';
  api.responder = (request, response) => {
    sent = JSON.parse(request.body).messages.at(-1).content;
    reviewResponse(request, response);
  };
  const result = await runCli(
    ['review', '--model', 'review-model', '--max-completion-tokens', '17', file],
    { env: env(), input: 'stdin_review_payload\n' },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(sent.includes('int explicit_file;'), true);
  assert.equal(sent.includes('stdin_review_payload'), true);
});

test('review rejects directories before any network call', async () => {
  const directory = tempDirectory();
  mkdirSync(join(directory, 'nested'));
  writeFileSync(join(directory, 'nested', 'secret.ts'), 'do not read');
  const result = await runCli(
    [
      'review',
      '--model',
      'review-model',
      '--max-completion-tokens',
      '10',
      '--file',
      directory,
    ],
    { env: env() },
  );
  assert.equal(result.code, 12);
  assert.equal(api.requests.length, 0);
});

test('review rejects oversized files and stdin before any network call', async () => {
  const directory = tempDirectory();
  const file = join(directory, 'large.txt');
  writeFileSync(file, 'x'.repeat(64));
  const fileResult = await runCli(
    [
      'review',
      '--model',
      'review-model',
      '--max-completion-tokens',
      '10',
      '--max-file-bytes',
      '8',
      '--file',
      file,
    ],
    { env: env() },
  );
  assert.equal(fileResult.code, 12);
  assert.equal(api.requests.length, 0);

  const stdinResult = await runCli(
    [
      'review',
      '--model',
      'review-model',
      '--max-completion-tokens',
      '10',
      '--max-file-bytes',
      '8',
    ],
    { env: env(), input: 'x'.repeat(64) },
  );
  assert.equal(stdinResult.code, 12);
  assert.equal(api.requests.length, 0);
});

test('review rejects binary content and aggregate input over budget', async () => {
  const directory = tempDirectory();
  const binary = join(directory, 'binary.dat');
  writeFileSync(binary, Buffer.from([0x41, 0x00, 0x42]));
  const binaryResult = await runCli(
    ['review', '--model', 'review-model', '--max-completion-tokens', '10', '--file', binary],
    { env: env() },
  );
  assert.equal(binaryResult.code, 12);
  assert.equal(api.requests.length, 0);

  const totalResult = await runCli(
    [
      'review',
      '--model',
      'review-model',
      '--max-completion-tokens',
      '10',
      '--max-total-bytes',
      '10',
      '--content',
      'x'.repeat(20),
    ],
    { env: env() },
  );
  assert.equal(totalResult.code, 12);
  assert.equal(api.requests.length, 0);
});

test('review requires at least one explicit source', async () => {
  const result = await runCli(
    ['review', '--model', 'review-model', '--max-completion-tokens', '10'],
    { env: env() },
  );
  assert.equal(result.code, 12);
  assert.equal(api.requests.length, 0);
});
