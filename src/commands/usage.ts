import { EXIT_CODES, usageError } from '../errors.js';
import { jsonRequested, stringOption, type ParsedCommand } from '../args.js';
import { writeLine, type CliIO } from '../io.js';
import { printJson } from '../output.js';
import { createRuntime, requestOptions } from '../runtime.js';

export async function usageCommand(
  io: CliIO,
  values: ParsedCommand['values'],
  positionals: string[],
): Promise<number> {
  const json = jsonRequested(values);
  const action = positionals[0] ?? 'list';
  if (action !== 'list' && action !== 'get' && action !== 'retrieve') {
    throw usageError('Usage: ninetwos usage list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--key ID]');
  }
  if (positionals.length > 1) throw usageError('Usage: ninetwos usage list');
  const runtime = await createRuntime(io, values, 'read');
  const query: { from?: string; to?: string; key?: string } = {};
  const from = stringOption(values, 'from');
  const to = stringOption(values, 'to');
  const key = stringOption(values, 'key');
  if (from) query.from = from;
  if (to) query.to = to;
  if (key) query.key = key;
  const result = await runtime.client.usage.list(query, requestOptions(runtime.settings));
  if (json) {
    printJson(io, result, runtime.secrets);
  } else {
    writeLine(
      io.stdout,
      `requests=${result.summary.requests} input_tokens=${result.summary.input_tokens} output_tokens=${result.summary.output_tokens} measured=${result.summary.measured} errors=${result.summary.errors}`,
    );
    for (const record of result.data) {
      writeLine(
        io.stdout,
        `${record.created_at}\t${record.id}\t${record.model.id}\t${record.outcome}\tinput=${record.usage.prompt_tokens}\toutput=${record.usage.completion_tokens}`,
      );
    }
  }
  return EXIT_CODES.OK;
}