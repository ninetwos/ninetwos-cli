import { EXIT_CODES, usageError } from '../errors.js';
import { jsonRequested, stringOption, type ParsedCommand } from '../args.js';
import { writeLine, type CliIO } from '../io.js';
import { printHuman, printJson } from '../output.js';
import { createRuntime, requestOptions } from '../runtime.js';
import { advertisedReasoningEfforts } from '../reasoning.js';

function unknown(value: number | boolean | null): string {
  return value === null ? 'unknown' : String(value);
}

function reasoning(model: Parameters<typeof advertisedReasoningEfforts>[0]): string {
  const efforts = advertisedReasoningEfforts(model);
  return efforts === null ? 'unknown' : efforts.length === 0 ? 'none' : efforts.join(',');
}

function defaultReasoningEffort(model: unknown): string {
  if (typeof model !== 'object' || model === null) return 'unknown';
  const value = (model as { default_reasoning_effort?: unknown }).default_reasoning_effort;
  return typeof value === 'string' && value ? value : 'unknown';
}

export async function modelsCommand(
  io: CliIO,
  values: ParsedCommand['values'],
  positionals: string[],
): Promise<number> {
  const json = jsonRequested(values);
  const action = positionals[0] ?? 'list';
  if (action !== 'list' && action !== 'retrieve' && action !== 'get') {
    throw usageError('Usage: ninetwos models list | ninetwos models retrieve <model-id>');
  }
  const runtime = await createRuntime(io, values, 'read');
  const options = requestOptions(runtime.settings);

  if (action === 'list') {
    if (positionals.length > 1) {
      throw usageError('Usage: ninetwos models list');
    }
    const result = await runtime.client.models.list(options);
    if (json) {
      printJson(io, result, runtime.secrets);
    } else {
      for (const model of result.data) {
        const limits = model.capabilities.limits;
        writeLine(
          io.stdout,
          `${model.id}\tcontext=${unknown(limits.context_window.effective)}\tmax_output=${unknown(limits.max_output_tokens.recommended)}\tstreaming=${unknown(model.capabilities.features.streaming)}	reasoning_efforts=${reasoning(model)}`,
        );
      }
      if (result.data.length === 0) printHuman(io, 'No discoverable models.');
    }
    return EXIT_CODES.OK;
  }

  const id = positionals[1] ?? stringOption(values, 'model');
  if (!id || positionals.length > 2) {
    throw usageError('Usage: ninetwos models retrieve <model-id>');
  }
  const model = await runtime.client.models.retrieve(id, options);
  if (json) {
    printJson(io, model, runtime.secrets);
  } else {
    writeLine(io.stdout, `id: ${model.id}`);
    writeLine(io.stdout, `owned_by: ${model.owned_by}`);
    writeLine(io.stdout, `capabilities_version: ${model.capabilities.version}`);
    writeLine(
      io.stdout,
      `context_window_effective: ${unknown(model.capabilities.limits.context_window.effective)}`,
    );
    writeLine(
      io.stdout,
      `max_output_recommended: ${unknown(model.capabilities.limits.max_output_tokens.recommended)}`,
    );
    writeLine(
      io.stdout,
      `streaming: ${unknown(model.capabilities.features.streaming)}`,
    );
    writeLine(io.stdout, `reasoning_efforts: ${reasoning(model)}`);
    writeLine(
      io.stdout,
      `default_reasoning_effort: ${defaultReasoningEffort(model)}`,
    );
    if (model.pricing) {
      writeLine(
        io.stdout,
        `pricing: ${model.pricing.input_per_million_tokens} input / ${model.pricing.output_per_million_tokens} output per million tokens (${model.pricing.currency})`,
      );
    }
  }
  return EXIT_CODES.OK;
}