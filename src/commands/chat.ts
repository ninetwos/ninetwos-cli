import { createInterface } from 'node:readline';
import type { ChatCompletion, ChatCompletionRequest } from '@ninetwos-/sdk';
import {
  booleanOption,
  integerOption,
  jsonRequested,
  numberOption,
  stringListOption,
  stringOption,
  type ParsedCommand,
} from '../args.js';
import { collectExplicitContent, inputLimits, sourcesToPrompt } from '../content.js';
import { errorOperation, EXIT_CODES, exitCodeForError, inputError, usageError } from '../errors.js';
import { assertTotalInputBudget } from '../input.js';
import { envValue, writeLine, type CliIO } from '../io.js';
import { printError, printHuman, printJson, printJsonLine } from '../output.js';
import { createRuntime, type Runtime } from '../runtime.js';
import {
  buildChatRequest,
  loadPendingOperation,
  resolveCompletionTokenLimit,
  resolveRequestReasoning,
  savePendingOperation,
} from '../sdk.js';
import { parseReasoningEffort } from '../reasoning.js';


interface ChatCommandOptions {
  mode: 'chat' | 'completion';
  signal?: AbortSignal;
}

function parseMaxTokens(values: ParsedCommand['values']): number | undefined {
  return integerOption(values, 'max-completion-tokens', {
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
  });
}

function selectedModel(io: CliIO, values: ParsedCommand['values']): string {
  const model = stringOption(values, 'model') ?? envValue(io, 'NINETWOS_MODEL');
  if (!model) {
    throw usageError(
      'A caller-selected model is required. Pass --model <id> or set NINETWOS_MODEL; discover ids with `ninetwos models list`.',
    );
  }
  return model;
}

function streamRequested(values: ParsedCommand['values']): boolean {
  const stream = booleanOption(values, 'stream') === true;
  const noStream = booleanOption(values, 'no-stream') === true;
  if (stream && noStream) throw usageError('--stream and --no-stream cannot be combined.');
  return stream && !noStream;
}

function idempotencyKey(io: CliIO, values: ParsedCommand['values']): string | undefined {
  return stringOption(values, 'idempotency-key') ?? envValue(io, 'NINETWOS_IDEMPOTENCY_KEY');
}

function requestParameters(values: ParsedCommand['values']): {
  temperature?: number;
  topP?: number;
  stop?: string[];
  reasoningEffort?: string;
  contextProfile?: string;
} {
  const temperature = numberOption(values, 'temperature', { min: 0, max: 2 });
  const topP = numberOption(values, 'top-p', { min: 0, max: 1 });
  const stop = stringListOption(values, 'stop');
  const reasoning = parseReasoningEffort(stringOption(values, 'reasoning-effort'));
  const contextProfile = stringOption(values, 'context-profile');
  return {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(stop.length > 0 ? { stop } : {}),
    ...(reasoning ? { reasoningEffort: reasoning } : {}),
    ...(contextProfile ? { contextProfile } : {}),
  };
}

function writeUsage(io: CliIO, completion: ChatCompletion): void {
  writeLine(
    io.stderr,
    `usage: prompt_tokens=${completion.usage.prompt_tokens} completion_tokens=${completion.usage.completion_tokens} total_tokens=${completion.usage.total_tokens}`,
  );
}

function outputCompletion(
  io: CliIO,
  completion: ChatCompletion,
  json: boolean,
  secrets: string[],
  showUsage: boolean,
): void {
  if (json) {
    printJson(io, completion, secrets);
    return;
  }
  const content = completion.choices[0]?.message.content ?? '';
  if (content.length > 0) {
    io.stdout.write(content);
    if (!content.endsWith('\n')) writeLine(io.stdout);
  } else {
    writeLine(io.stdout);
  }
  if (showUsage) writeUsage(io, completion);
}

async function persistErrorRecovery(
  io: CliIO,
  values: ParsedCommand['values'],
  error: unknown,
): Promise<void> {
  const path = stringOption(values, 'recovery-file');
  if (!path) return;
  const operation = errorOperation(error);
  if (!operation) return;
  await savePendingOperation(io, path, operation, booleanOption(values, 'force') === true);
}

async function resumeOperation(
  io: CliIO,
  values: ParsedCommand['values'],
  path: string,
  json: boolean,
  signal?: AbortSignal,
): Promise<number> {
  const runtime = await createRuntime(io, values, 'chat');
  const pending = await loadPendingOperation(io, path);
  const operation = runtime.client.operations.restore(pending);
  const operationPath = stringOption(values, 'operation-file');
  const force = booleanOption(values, 'force') === true;
  if (operationPath) await savePendingOperation(io, operationPath, operation.toJSON(), force);
  try {
    const completion = await operation.recover({
      timeoutMs: runtime.settings.recoveryTimeoutMs,
      pollIntervalMs: runtime.settings.recoveryPollMs,
      ...(signal ? { signal } : {}),
    });
    if (operationPath) await savePendingOperation(io, operationPath, operation.toJSON(), true);
    outputCompletion(
      io,
      completion,
      json,
      runtime.secrets,
      booleanOption(values, 'show-usage') === true,
    );
    return EXIT_CODES.OK;
  } catch (error) {
    if (operationPath) {
      await savePendingOperation(io, operationPath, operation.toJSON(), true).catch(() => undefined);
    }
    await persistErrorRecovery(io, values, error);
    throw error;
  }
}

async function interactiveChat(
  io: CliIO,
  values: ParsedCommand['values'],
  runtime: Runtime,
  json: boolean,
  signal?: AbortSignal,
): Promise<number> {
  const model = selectedModel(io, values);
  const limits = await resolveCompletionTokenLimit(
    runtime.client,
    model,
    parseMaxTokens(values),
  );
  const system = stringOption(values, 'system');
  const history: ChatCompletionRequest['messages'] = [];
  if (system) history.push({ role: 'system', content: system });
  const parameters = requestParameters(values);
  const reasoning = await resolveRequestReasoning(
    runtime.client,
    model,
    parameters.reasoningEffort,
    limits.modelInfo,
  );
  if (reasoning.warning) writeLine(io.stderr, `warning: ${reasoning.warning}`);
  const requestParametersWithReasoning = {
    ...parameters,
    ...(reasoning.reasoningEffort !== undefined
      ? { reasoningEffort: reasoning.reasoningEffort }
      : {}),
  };
  const baseKey = idempotencyKey(io, values);
  const stream = streamRequested(values);

  const rl = createInterface({
    input: io.stdin as NodeJS.ReadStream,
    output: io.stderr as unknown as NodeJS.WritableStream,
    terminal: true,
  });
  rl.setPrompt('you> ');
  if (!json) {
    writeLine(
      io.stderr,
      `Interactive chat with ${model}. Type /exit to quit or /clear to reset history.`,
    );
  }
  let turn = 0;
  const iterator = rl[Symbol.asyncIterator]();
  try {
    for (;;) {
      rl.prompt();
      const next = await iterator.next();
      if (next.done) break;
      const line = String(next.value).trim();
      if (!line) continue;
      if (line === '/exit' || line === '/quit') break;
      if (line === '/clear') {
        history.splice(system ? 1 : 0);
        if (!json) printHuman(io, 'History cleared.');
        continue;
      }
      turn += 1;
      history.push({ role: 'user', content: line });
      const request = buildChatRequest({
        model,
        messages: [...history],
        maxCompletionTokens: limits.maxCompletionTokens,
        ...requestParametersWithReasoning,
        stream,
        ...(stream ? { includeUsage: true } : {}),
      });
      const key = baseKey ? `${baseKey}-turn-${turn}` : undefined;
      const operation = runtime.client.chat.completions.operation(request, {
        ...(key ? { idempotencyKey: key } : {}),
      });
      try {
        if (stream) {
          const streamResult = await operation.stream({ ...(signal ? { signal } : {}) });
          let content = '';
          for await (const event of streamResult) {
            if (event.type === 'chunk') {
              const delta = event.chunk.choices[0]?.delta.content ?? '';
              content += delta;
              if (!json && delta) io.stdout.write(delta);
            }
          }
          const completion = await streamResult.finalCompletion();
          const finalContent = completion.choices[0]?.message.content ?? content;
          history.push({ role: 'assistant', content: finalContent });
          if (json) {
            printJsonLine(
              io,
              streamResult.replayed
                ? { ...completion, replay: streamResult.replay }
                : completion,
              runtime.secrets,
            );
          } else {
            const visible = streamResult.replayed ? finalContent : content;
            if (visible.length > 0) {
              io.stdout.write(visible);
              if (!visible.endsWith('\n')) writeLine(io.stdout);
            }
            if (booleanOption(values, 'show-usage') === true) writeUsage(io, completion);
          }
        } else {
          const completion = await operation.execute({ ...(signal ? { signal } : {}) });
          history.push({
            role: 'assistant',
            content: completion.choices[0]?.message.content ?? '',
          });
          if (json) printJsonLine(io, completion, runtime.secrets);
          else {
            outputCompletion(io, completion, false, runtime.secrets, false);
            if (booleanOption(values, 'show-usage') === true) writeUsage(io, completion);
          }
        }
      } catch (error) {
        printError(io, error, { json, secrets: runtime.secrets });
        return exitCodeForError(error);
      }
    }
  } finally {
    rl.close();
  }
  return EXIT_CODES.OK;
}

export async function chatCommand(
  io: CliIO,
  values: ParsedCommand['values'],
  positionals: string[],
  options: ChatCommandOptions,
): Promise<number> {
  const json = jsonRequested(values);
  const positionalText = positionals.join(' ');
  const hasExplicitInput =
    positionalText.length > 0 ||
    stringOption(values, 'prompt') !== undefined ||
    stringListOption(values, 'content').length > 0 ||
    stringListOption(values, 'file').length > 0;
  const resume = stringOption(values, 'resume');
  if (resume) {
    if (
      hasExplicitInput ||
      stringOption(values, 'model') !== undefined ||
      stringOption(values, 'idempotency-key') !== undefined
    ) {
      throw usageError(
        '--resume cannot be combined with a model, idempotency key, prompt, content, or file input.',
      );
    }
    return resumeOperation(io, values, resume, json, options.signal);
  }

  const explicitlyInteractive = booleanOption(values, 'interactive') === true;
  const explicitlyNonInteractive = booleanOption(values, 'no-interactive') === true;
  if (explicitlyInteractive && explicitlyNonInteractive) {
    throw usageError('--interactive and --no-interactive cannot be combined.');
  }
  const autoInteractive =
    options.mode === 'chat' &&
    !explicitlyNonInteractive &&
    io.stdin.isTTY === true &&
    io.stdout.isTTY === true &&
    !hasExplicitInput;
  const interactive = explicitlyInteractive || autoInteractive;
  if (interactive) {
    if (hasExplicitInput) {
      throw usageError('Interactive chat cannot be combined with explicit prompt, content, or file input.');
    }
    if (!io.stdin.isTTY || !io.stdout.isTTY) {
      throw usageError('Interactive chat requires a terminal. Use non-interactive input or --no-interactive.');
    }
    if (stringOption(values, 'operation-file') || stringOption(values, 'recovery-file')) {
      throw usageError('Operation recovery files are only supported for non-interactive chat/completion.');
    }
    const runtime = await createRuntime(io, values, 'chat');
    return interactiveChat(io, values, runtime, json, options.signal);
  }

  const model = selectedModel(io, values);
  const inputBudget = inputLimits(values);
  const collected = await collectExplicitContent(io, values, {
    positionalText,
    readStdin: true,
  });
  const system = stringOption(values, 'system');
  assertTotalInputBudget(
    collected.totalBytes + (system ? Buffer.byteLength(system, 'utf8') : 0),
    inputBudget.maxTotalBytes,
  );
  if (collected.sources.length === 0 || collected.sources.every((source) => source.text.length === 0)) {
    throw inputError(
      options.mode === 'completion'
        ? 'No completion input supplied. Pass a prompt, --file, --content, or pipe UTF-8 text on stdin.'
        : 'No chat input supplied. Pass a prompt, --file, --content, or pipe UTF-8 text on stdin.',
    );
  }
  const userContent = sourcesToPrompt(collected.sources, { rawStdin: true });
  const runtime = await createRuntime(io, values, 'chat');
  const limits = await resolveCompletionTokenLimit(
    runtime.client,
    model,
    parseMaxTokens(values),
  );
  const stream = streamRequested(values);
  const includeUsage = booleanOption(values, 'include-usage') === true;
  if (includeUsage && !stream) throw usageError('--include-usage requires --stream.');
  const messages: ChatCompletionRequest['messages'] = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: userContent });
  const parameters = requestParameters(values);
  const reasoning = await resolveRequestReasoning(
    runtime.client,
    model,
    parameters.reasoningEffort,
    limits.modelInfo,
  );
  if (reasoning.warning) writeLine(io.stderr, `warning: ${reasoning.warning}`);
  const request = buildChatRequest({
    model,
    messages,
    maxCompletionTokens: limits.maxCompletionTokens,
    ...parameters,
    ...(reasoning.reasoningEffort !== undefined
      ? { reasoningEffort: reasoning.reasoningEffort }
      : {}),
    stream,
    ...(stream ? { includeUsage: true } : {}),
  });

  const key = idempotencyKey(io, values);
  const operation = runtime.client.chat.completions.operation(request, {
    ...(key ? { idempotencyKey: key } : {}),
  });
  const operationPath = stringOption(values, 'operation-file');
  const force = booleanOption(values, 'force') === true;
  if (operationPath) await savePendingOperation(io, operationPath, operation.toJSON(), force);

  try {
    if (stream) {
      const streamResult = await operation.stream({ ...(options.signal ? { signal: options.signal } : {}) });
      if (operationPath) await savePendingOperation(io, operationPath, operation.toJSON(), true);
      let streamedContent = '';
      for await (const event of streamResult) {
        if (event.type === 'chunk' && !json) {
          const delta = event.chunk.choices[0]?.delta.content ?? '';
          streamedContent += delta;
          if (delta) io.stdout.write(delta);
        } else if (event.type === 'chunk') {
          streamedContent += event.chunk.choices[0]?.delta.content ?? '';
        }
      }
      const completion = await streamResult.finalCompletion();
      if (operationPath) await savePendingOperation(io, operationPath, operation.toJSON(), true);
      if (json) {
        printJson(
          io,
          streamResult.replayed
            ? { ...completion, replay: streamResult.replay }
            : completion,
          runtime.secrets,
        );
      } else if (streamResult.replayed) {
        const content = completion.choices[0]?.message.content ?? '';
        if (content.length > 0) {
          io.stdout.write(content);
          if (!content.endsWith('\n')) writeLine(io.stdout);
        } else {
          writeLine(io.stdout);
        }
        if (booleanOption(values, 'show-usage') === true) writeUsage(io, completion);
      } else {
        if (streamedContent.length > 0 && !streamedContent.endsWith('\n')) writeLine(io.stdout);
        if (booleanOption(values, 'show-usage') === true) writeUsage(io, completion);
      }
    } else {
      const completion = await operation.execute({
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (operationPath) await savePendingOperation(io, operationPath, operation.toJSON(), true);
      outputCompletion(
        io,
        completion,
        json,
        runtime.secrets,
        booleanOption(values, 'show-usage') === true,
      );
    }
  } catch (error) {
    if (operationPath) {
      await savePendingOperation(io, operationPath, operation.toJSON(), true).catch(() => undefined);
    }
    await persistErrorRecovery(io, values, error);
    throw error;
  }
  return EXIT_CODES.OK;
}
