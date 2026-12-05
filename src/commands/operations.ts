import { EXIT_CODES, usageError } from '../errors.js';
import { jsonRequested, stringOption, type ParsedCommand } from '../args.js';
import { writeLine, type CliIO } from '../io.js';
import { printJson } from '../output.js';
import { createRuntime } from '../runtime.js';
import { loadPendingOperation } from '../sdk.js';

export async function operationsCommand(
  io: CliIO,
  values: ParsedCommand['values'],
  positionals: string[],
  signal?: AbortSignal,
): Promise<number> {
  const json = jsonRequested(values);
  const action = positionals[0];
  if (action !== 'recover' && action !== 'replay') {
    throw usageError(
      'Usage: ninetwos operations recover <operation-file> | ninetwos operations replay <operation-file>',
    );
  }
  const file = positionals[1] ?? stringOption(values, 'operation');
  if (!file || positionals.length > 2) {
    throw usageError(`Usage: ninetwos operations ${action} <operation-file>`);
  }
  const runtime = await createRuntime(io, values, 'chat');
  const pending = await loadPendingOperation(io, file);
  const operation = runtime.client.operations.restore(pending);
  const completion =
    action === 'recover'
      ? await operation.recover({
          timeoutMs: runtime.settings.recoveryTimeoutMs,
          pollIntervalMs: runtime.settings.recoveryPollMs,
          ...(signal ? { signal } : {}),
        })
      : await operation.replay({ ...(signal ? { signal } : {}) });
  if (json) {
    printJson(io, completion, runtime.secrets);
  } else {
    const content = completion.choices[0]?.message.content ?? '';
    if (content) {
      io.stdout.write(content);
      if (!content.endsWith('\n')) writeLine(io.stdout);
    } else {
      writeLine(io.stdout);
    }
  }
  return EXIT_CODES.OK;
}
