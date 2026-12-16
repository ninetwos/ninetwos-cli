import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolatedEnv, parseJson, runCli, tempDirectory } from './helpers/harness.js';
import { MockApi, sendJson } from './helpers/mock-api.js';

const api = new MockApi();
const deviceToken = 'ntwd_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const agent = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  slug: 'security-review',
  name: 'Security Review',
  description: 'Review authorized code.',
  lifecycle: 'active',
  version: 3,
  config: {
    schema: 'ninetwos.agent/v1',
    identity: { slug: 'security-review', name: 'Security Review', description: '' },
    instructions: { system: 'Inspect.', objective: '', skills: [], promptTemplates: [], output: '' },
    model: { provider: 'ninetwos', modelId: 'zuv-1' },
    tools: { native: ['read'], custom: [], mcp: [], extensions: [], codeMode: false, integrations: [] },
    execution: {
      location: 'local', repositoryScope: [],
      permissions: { read: true, write: false, shell: false, network: false, externalWrite: false },
      toolApproval: 'allow-authorized', toolExecution: 'parallel', limits: {}, persistence: 'session',
    },
    triggers: { manual: true, events: [] }, artifacts: [], completion: { criteria: [] },
    recovery: { mode: 'session', maxAttempts: 1 },
  },
  createdBy: 'user', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', archivedAt: null,
};
const execution = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', agentId: agent.id, agentVersion: 3,
  libraryId: null, config: agent.config, input: 'Review this scope', status: 'queued',
  executionLocation: 'local', workerRef: null, modelProvider: 'ninetwos', modelId: 'zuv-1',
  output: '', error: null, events: [], artifacts: [], usage: {}, costUsd: null,
  requestedBy: 'user', missionId: null, monitorId: null, cancelRequestedAt: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  startedAt: null, completedAt: null,
};

before(async () => api.start());
after(async () => api.stop());
beforeEach(() => api.reset());

function env(overrides: NodeJS.ProcessEnv = {}) {
  return isolatedEnv({
    NINETWOS_DEVICE_TOKEN: deviceToken,
    NINETWOS_BASE_URL: api.origin,
    ...overrides,
  });
}

test('agents list, library, inspect and execute use the shared account API', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  api.responder = (request, response) => {
    assert.equal(request.headers.authorization, `Bearer ${deviceToken}`);
    if (request.method === 'GET' && request.path === '/api/account/agents') {
      sendJson(response, 200, {
        agents: [agent],
        library: [{ id: 'security-review', version: 1, category: 'security', purpose: 'Review', requiredTools: [], inputs: [], outputs: [], documentation: '', config: agent.config }],
        executions: [execution],
      });
      return;
    }
    if (request.method === 'GET' && request.path === `/api/account/agents/${agent.id}`) {
      sendJson(response, 200, { agent, versions: [{ version: 3, createdBy: 'user', createdAt: agent.createdAt }] });
      return;
    }
    if (request.method === 'POST' && request.path === '/api/account/agents/executions') {
      bodies.push(JSON.parse(request.body));
      assert.equal(request.headers['idempotency-key'], 'agent-execution-key');
      sendJson(response, 201, { execution });
      return;
    }
    sendJson(response, 404, { error: { code: 'not_found', message: 'unexpected route' } });
  };

  const listed = await runCli(['agents', 'list', '--json'], { env: env() });
  assert.equal(listed.code, 0, listed.stderr);
  assert.equal(parseJson(listed.stdout).agents[0].slug, 'security-review');

  const library = await runCli(['agents', 'library', '--json'], { env: env() });
  assert.equal(library.code, 0, library.stderr);
  assert.equal(parseJson(library.stdout).library[0].id, 'security-review');

  const detail = await runCli(['agents', 'get', agent.id, '--json'], { env: env() });
  assert.equal(detail.code, 0, detail.stderr);
  assert.deepEqual(parseJson(detail.stdout).versions.map((version: { version: number }) => version.version), [3]);

  const executed = await runCli([
    'agents', 'execute', agent.id, '--prompt', 'Review this scope', '--model', 'zuv-1',
    '--reasoning-effort', 'high', '--idempotency-key', 'agent-execution-key', '--json',
  ], { env: env() });
  assert.equal(executed.code, 0, executed.stderr);
  assert.equal(parseJson(executed.stdout).execution.status, 'queued');
  assert.equal(bodies[0]?.agentId, agent.id);
  assert.equal(bodies[0]?.input, 'Review this scope');
  assert.deepEqual(bodies[0]?.model, {
    provider: 'ninetwos', modelId: 'zuv-1', reasoningEffort: 'high',
  });
});

test('agents create sends the authoritative versioned configuration document', async () => {
  const directory = tempDirectory();
  const file = join(directory, 'agent.json');
  writeFileSync(file, JSON.stringify(agent.config));
  let received: Record<string, unknown> | undefined;
  api.responder = (request, response) => {
    if (request.method === 'POST' && request.path === '/api/account/agents') {
      received = JSON.parse(request.body);
      sendJson(response, 201, { agent });
      return;
    }
    sendJson(response, 404, { error: { code: 'not_found', message: 'unexpected route' } });
  };
  const created = await runCli(['agents', 'create', '--file', file, '--json'], { env: env() });
  assert.equal(created.code, 0, created.stderr);
  assert.equal(parseJson(created.stdout).agent.id, agent.id);
  assert.deepEqual((received?.config as typeof agent.config).identity, agent.config.identity);
});

test('agents reject an inference API key instead of silently using a different account', async () => {
  const result = await runCli(['agents', 'list', '--json'], {
    env: isolatedEnv({ NINETWOS_API_KEY: 'ntw_inference_key', NINETWOS_BASE_URL: api.origin }),
  });
  assert.equal(result.code, 3);
  const error = parseJson(result.stderr);
  assert.equal(error.error.code, 'account_credential_required');
});
test('auth verify accepts a device credential through NINETWOS_DEVICE_TOKEN', async () => {
  api.responder = (request, response) => {
    if (request.method === 'GET' && request.path === '/api/account/agents') {
      sendJson(response, 200, { agents: [agent], executions: [], library: [] });
      return;
    }
    sendJson(response, 404, { error: { code: 'not_found', message: 'unexpected route' } });
  };
  const result = await runCli(['auth', 'verify', '--json'], { env: env() });
  assert.equal(result.code, 0, result.stderr);
  const document = parseJson(result.stdout);
  assert.equal(document.verified, true);
  assert.equal(document.credential_type, 'device');
  assert.equal(document.agent_count, 1);
});
