import {
  CliError,
  EXIT_CODES,
  inputError,
  usageError,
} from '../errors.js';
import {
  integerOption,
  jsonRequested,
  stringListOption,
  stringOption,
  type ParsedCommand,
} from '../args.js';
import { decodeUtf8, readBoundedFile } from '../input.js';
import { writeLine, type CliIO } from '../io.js';
import { printHuman, printJson } from '../output.js';
import { createRuntime } from '../runtime.js';

const USAGE = `Usage:
  ninetwos agents list [--json]
  ninetwos agents library [--json]
  ninetwos agents get <agent-id> [--json]
  ninetwos agents create --file agent.json [--json]
  ninetwos agents update <agent-id> --expected-version N --file agent.json [--json]
  ninetwos agents lifecycle <agent-id> <active|disabled|archived> [--json]
  ninetwos agents instantiate <library-id> [--slug SLUG] [--json]
  ninetwos agents execute <agent-id> --prompt TEXT [--model ID]
                              [--context-profile ID] [--reasoning-effort LEVEL]
                              [--execution-location local|embedded|github]
                              [--idempotency-key KEY] [--json]
  ninetwos agents executions [list] [--agent ID] [--json]
  ninetwos agents executions get <execution-id> [--json]
  ninetwos agents executions cancel <execution-id> [--json]`;

function requireDeviceCredential(token: string): string {
  if (!/^ntwd_[0-9a-f-]{36}_[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new CliError(
      'Agent operations require a NineTwo\'s CLI device credential (ntwd_...).',
      {
        code: 'account_credential_required',
        exitCode: EXIT_CODES.AUTHENTICATION,
        details: {
          hint: 'Set NINETWOS_DEVICE_TOKEN to the one-time token returned by the Console CLI/device authorization flow. Inference API keys are not accepted by account endpoints.',
        },
      },
    );
  }
  return token;
}

async function configFromFile(io: CliIO, values: ParsedCommand['values']) {
  const [path] = stringListOption(values, 'file');
  if (!path || stringListOption(values, 'file').length !== 1) {
    throw usageError('Provide exactly one --file PATH containing a ninetwos.agent/v1 JSON document.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeUtf8(await readBoundedFile(io, path, 1_048_576), path)) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) throw inputError(`Agent configuration file is not valid JSON: ${error.message}`);
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw inputError('The agent configuration file must contain a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function agentLine(agent: { id: string; version: number; lifecycle: string; name: string; slug: string }) {
  return `${agent.id}  v${agent.version}  ${agent.lifecycle.padEnd(8)}  ${agent.slug}  ${agent.name}`;
}

function executionLine(execution: {
  id: string;
  status: string;
  modelId: string | null;
  agentId: string | null;
  libraryId: string | null;
}) {
  return `${execution.id}  ${execution.status.padEnd(10)}  ${execution.modelId ?? 'model-pending'}  ${
    execution.agentId ?? execution.libraryId ?? 'inline-config'
  }`;
}

export async function agentsCommand(
  io: CliIO,
  values: ParsedCommand['values'],
  positionals: string[],
): Promise<number> {
  const json = jsonRequested(values);
  const action = positionals[0];
  if (!action) throw usageError(USAGE);
  const runtime = await createRuntime(io, values, 'read', { account: true });
  requireDeviceCredential(runtime.credential.apiKey);
  const request = { timeout: { headersTimeoutMs: 30_000, requestTimeoutMs: 30_000 } };

  if (action === 'list') {
    if (positionals.length > 1) throw usageError(USAGE);
    const result = await runtime.client.agents.list({}, request);
    if (json) printJson(io, { agents: result.agents }, runtime.secrets);
    else result.agents.forEach((agent) => printHuman(io, agentLine(agent)));
    if (!json && !result.agents.length) printHuman(io, 'No custom agents are configured.');
    return EXIT_CODES.OK;
  }

  if (action === 'library') {
    if (positionals.length > 1) throw usageError(USAGE);
    const library = await runtime.client.agents.library({}, request);
    if (json) printJson(io, { library }, runtime.secrets);
    else library.forEach((entry) => printHuman(io, `${entry.id}  v${entry.version}  ${entry.category}  ${entry.purpose}`));
    return EXIT_CODES.OK;
  }

  if (action === 'get') {
    const id = positionals[1];
    if (!id || positionals.length > 2) throw usageError(USAGE);
    const result = await runtime.client.agents.retrieve(id, {}, request);
    if (json) printJson(io, result, runtime.secrets);
    else {
      printHuman(io, agentLine(result.agent));
      printHuman(io, `Versions: ${result.versions.map((version) => version.version).join(', ')}`);
      printHuman(io, JSON.stringify(result.agent.config, null, 2));
    }
    return EXIT_CODES.OK;
  }

  if (action === 'create') {
    if (positionals.length > 1) throw usageError(USAGE);
    const config = await configFromFile(io, values);
    const agent = await runtime.client.agents.create({ config: config as never }, request);
    if (json) printJson(io, { agent }, runtime.secrets);
    else printHuman(io, `Created ${agentLine(agent)}`);
    return EXIT_CODES.OK;
  }

  if (action === 'update') {
    const id = positionals[1];
    const expectedVersion = integerOption(values, 'expected-version', { min: 1, max: 1_000_000 });
    if (!id || positionals.length > 2 || !expectedVersion) throw usageError(USAGE);
    const config = await configFromFile(io, values);
    const agent = await runtime.client.agents.update(
      id,
      { expectedVersion, config: config as never },
      request,
    );
    if (json) printJson(io, { agent }, runtime.secrets);
    else printHuman(io, `Updated ${agentLine(agent)}`);
    return EXIT_CODES.OK;
  }

  if (action === 'lifecycle') {
    const id = positionals[1];
    const lifecycle = positionals[2] ?? stringOption(values, 'lifecycle');
    if (!id || positionals.length > 3 || !['active', 'disabled', 'archived'].includes(lifecycle ?? '')) {
      throw usageError(USAGE);
    }
    const agent = await runtime.client.agents.setLifecycle(
      id,
      lifecycle as 'active' | 'disabled' | 'archived',
      {},
      request,
    );
    if (json) printJson(io, { agent }, runtime.secrets);
    else printHuman(io, `Updated ${agentLine(agent)}`);
    return EXIT_CODES.OK;
  }

  if (action === 'instantiate') {
    const libraryId = positionals[1] ?? stringOption(values, 'library');
    if (!libraryId || positionals.length > 2) throw usageError(USAGE);
    const slug = stringOption(values, 'slug');
    const agent = await runtime.client.agents.instantiate(
      { libraryId, ...(slug ? { slug } : {}) },
      request,
    );
    if (json) printJson(io, { agent }, runtime.secrets);
    else printHuman(io, `Created ${agentLine(agent)}`);
    return EXIT_CODES.OK;
  }

  if (action === 'execute') {
    const agentId = positionals[1] ?? stringOption(values, 'agent');
    const libraryId = stringOption(values, 'library');
    const prompt = stringOption(values, 'prompt') ?? positionals.slice(2).join(' ').trim();
    if ((!agentId && !libraryId) || (agentId && libraryId) || !prompt) throw usageError(USAGE);
    const model = stringOption(values, 'model');
    const contextProfile = stringOption(values, 'context-profile');
    const reasoningEffort = stringOption(values, 'reasoning-effort');
    const executionLocation = stringOption(values, 'execution-location');
    if (executionLocation && !['local', 'embedded', 'github'].includes(executionLocation)) {
      throw usageError('--execution-location must be local, embedded or github.');
    }
    const idempotencyKey = stringOption(values, 'idempotency-key');
    const execution = await runtime.client.agents.executions.create(
      {
        ...(agentId ? { agentId } : {}),
        ...(libraryId ? { libraryId } : {}),
        input: prompt,
        ...(executionLocation ? { executionLocation: executionLocation as 'local' | 'embedded' | 'github' } : {}),
        ...(model ? { model: {
          provider: 'ninetwos',
          modelId: model,
          ...(contextProfile ? { contextProfile } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
        } } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      },
      request,
    );
    if (json) printJson(io, { execution }, runtime.secrets);
    else printHuman(io, `Queued ${executionLine(execution)}`);
    return EXIT_CODES.OK;
  }

  if (action === 'executions') {
    const sub = positionals[1] ?? 'list';
    if (sub === 'list' || sub === undefined) {
      if (positionals.length > 2) throw usageError(USAGE);
      const agentId = stringOption(values, 'agent');
      const executions = await runtime.client.agents.executions.list(agentId, {}, request);
      if (json) printJson(io, { executions }, runtime.secrets);
      else executions.forEach((execution) => printHuman(io, executionLine(execution)));
      if (!json && !executions.length) printHuman(io, 'No agent executions exist.');
      return EXIT_CODES.OK;
    }
    if (sub === 'get') {
      const id = positionals[2];
      if (!id || positionals.length > 3) throw usageError(USAGE);
      const execution = await runtime.client.agents.executions.retrieve(id, {}, request);
      if (json) printJson(io, { execution }, runtime.secrets);
      else {
        printHuman(io, executionLine(execution));
        if (execution.output) writeLine(io.stdout, execution.output);
        if (execution.error) writeLine(io.stderr, execution.error);
      }
      return EXIT_CODES.OK;
    }
    if (sub === 'cancel') {
      const id = positionals[2];
      if (!id || positionals.length > 3) throw usageError(USAGE);
      const execution = await runtime.client.agents.executions.cancel(id, {}, request);
      if (json) printJson(io, { execution }, runtime.secrets);
      else printHuman(io, `Cancelled ${executionLine(execution)}`);
      return EXIT_CODES.OK;
    }
    throw usageError(USAGE);
  }

  throw usageError(USAGE);
}
