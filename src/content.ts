import {
  assertTotalInputBudget,
  decodeUtf8,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  HARD_MAX_FILE_BYTES,
  HARD_MAX_TOTAL_BYTES,
  MAX_EXPLICIT_FILES,
  readBoundedFile,
  readBoundedStdin,
} from './input.js';
import { integerOption, stringListOption, stringOption, type ParsedCommand } from './args.js';
import { inputError } from './errors.js';
import type { CliIO } from './io.js';

export interface ContentSource {
  label: string;
  text: string;
  kind: 'argument' | 'option' | 'content' | 'file' | 'stdin';
}

export interface InputLimits {
  maxFileBytes: number;
  maxTotalBytes: number;
}

export function inputLimits(values: ParsedCommand['values']): InputLimits {
  return {
    maxFileBytes:
      integerOption(values, 'max-file-bytes', { min: 1, max: HARD_MAX_FILE_BYTES }) ??
      DEFAULT_MAX_FILE_BYTES,
    maxTotalBytes:
      integerOption(values, 'max-total-bytes', { min: 1, max: HARD_MAX_TOTAL_BYTES }) ??
      DEFAULT_MAX_TOTAL_BYTES,
  };
}

export interface CollectOptions {
  positionalText?: string;
  extraFiles?: string[];
  readStdin: boolean;
  includePromptOption?: boolean;
  includeContentOption?: boolean;
  includeFileOption?: boolean;
}

/**
 * Collect only caller-named text. No glob expansion, directory walking, git
 * inspection, environment scraping, or implicit file discovery is performed.
 */
export async function collectExplicitContent(
  io: CliIO,
  values: ParsedCommand['values'],
  options: CollectOptions,
): Promise<{ sources: ContentSource[]; totalBytes: number }> {
  const limits = inputLimits(values);
  const sources: ContentSource[] = [];
  let totalBytes = 0;

  const add = (source: ContentSource): void => {
    totalBytes += Buffer.byteLength(source.text, 'utf8');
    assertTotalInputBudget(totalBytes, limits.maxTotalBytes);
    sources.push(source);
  };

  if (options.positionalText !== undefined && options.positionalText.length > 0) {
    add({ label: 'prompt', text: options.positionalText, kind: 'argument' });
  }

  if (options.includePromptOption !== false) {
    const prompt = stringOption(values, 'prompt');
    if (prompt !== undefined) add({ label: 'prompt', text: prompt, kind: 'option' });
  }

  const contents = options.includeContentOption === false ? [] : stringListOption(values, 'content');
  const labels = stringListOption(values, 'label');
  if (labels.length > contents.length) {
    throw inputError('--label may only be used together with --content and cannot outnumber it.');
  }
  contents.forEach((text, index) => {
    add({ label: labels[index] ?? `content-${index + 1}`, text, kind: 'content' });
  });

  const optionFiles = options.includeFileOption === false ? [] : stringListOption(values, 'file');
  const files = [...(options.extraFiles ?? []), ...optionFiles];
  if (files.length > MAX_EXPLICIT_FILES) {
    throw inputError(`At most ${MAX_EXPLICIT_FILES} explicit files may be supplied.`, {
      max_files: MAX_EXPLICIT_FILES,
    });
  }
  const stdinFiles = files.filter((file) => file === '-').length;
  if (stdinFiles > 1) throw inputError('Standard input may only be supplied once.');
  let stdinConsumed = false;
  for (const file of files) {
    if (file === '-') {
      const bytes = await readBoundedStdin(io, limits.maxFileBytes);
      add({
        label: 'stdin',
        text: decodeUtf8(bytes, 'standard input'),
        kind: 'stdin',
      });
      stdinConsumed = true;
      continue;
    }
    const bytes = await readBoundedFile(io, file, limits.maxFileBytes);
    add({ label: file, text: decodeUtf8(bytes, `file ${file}`), kind: 'file' });
  }

  if (options.readStdin && !stdinConsumed && !io.stdin.isTTY) {
    const bytes = await readBoundedStdin(io, limits.maxFileBytes);
    if (bytes.length > 0) {
      add({ label: 'stdin', text: decodeUtf8(bytes, 'standard input'), kind: 'stdin' });
    }
  }

  return { sources, totalBytes };
}

export function sourcesToPrompt(
  sources: ContentSource[],
  options: { rawStdin?: boolean } = {},
): string {
  return sources
    .map((source) => {
      if (
        source.kind === 'argument' ||
        source.kind === 'option' ||
        (source.kind === 'stdin' && options.rawStdin === true)
      ) {
        return source.text;
      }
      return `--- BEGIN ${source.label} ---\n${source.text}\n--- END ${source.label} ---`;
    })
    .join('\n\n');
}
