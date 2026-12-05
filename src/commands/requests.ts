import { EXIT_CODES, usageError } from '../errors.js';
import { jsonRequested, type ParsedCommand } from '../args.js';
import { writeLine, type CliIO } from '../io.js';
import { printJson } from '../output.js';
import { createRuntime, requestOptions } from '../runtime.js';

export async function requestStatusCommand(
  io: CliIO,
  values: ParsedCommand['values'],
  positionals: string[],
): Promise<number> {
  const json = jsonRequested(values);
  const action = positionals[0];
  if (action !== 'get' && action !== 'retrieve' && action !== 'status') {
    throw usageError('Usage: ninetwos requests status <request-uuid>');
  }
  const id = positionals[1];
  if (!id || positionals.length > 2) {
    throw usageError('Usage: ninetwos requests status <request-uuid>');
  }
  const runtime = await createRuntime(io, values, 'read');
  const result = await runtime.client.requests.retrieve(id, requestOptions(runtime.settings));
  if (json) {
    printJson(io, result, runtime.secrets);
  } else {
    writeLine(io.stdout, `id: ${result.id}`);
    writeLine(io.stdout, `status: ${result.status}`);
    writeLine(io.stdout, `status_detail: ${result.status_detail}`);
    writeLine(io.stdout, `input_tokens: ${result.input_tokens ?? 'unknown'}`);
    writeLine(io.stdout, `output_tokens: ${result.output_tokens ?? 'unknown'}`);
    writeLine(io.stdout, `finish_reason: ${result.finish_reason ?? 'unknown'}`);
    writeLine(io.stdout, `created_at: ${result.created_at}`);
    if (result.completed_at) writeLine(io.stdout, `completed_at: ${result.completed_at}`);
  }
  return EXIT_CODES.OK;
}