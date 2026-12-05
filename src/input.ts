import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inputError } from './errors.js';
import type { CliIO } from './io.js';

export const DEFAULT_MAX_FILE_BYTES = 1_048_576;
export const DEFAULT_MAX_TOTAL_BYTES = 4_194_304;
export const HARD_MAX_FILE_BYTES = 8_388_608;
export const HARD_MAX_TOTAL_BYTES = 16_777_216;
export const MAX_EXPLICIT_FILES = 32;
export const MAX_API_KEY_BYTES = 65_536;

export function resolveUserPath(io: CliIO, path: string): string {
  return resolve(io.cwd, path);
}

export async function readBoundedFile(
  io: CliIO,
  path: string,
  maxBytes: number,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw inputError('The file size bound must be a positive integer.');
  }
  const resolved = resolveUserPath(io, path);
  const handle = await open(resolved, 'r').catch((error: unknown) => {
    throw inputError(`Cannot open explicit file: ${path}`, {
      path,
      reason: (error as NodeJS.ErrnoException).code ?? 'open_failed',
    });
  });
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw inputError(`Explicit input is not a regular file: ${path}`, { path });
    if (stat.size > maxBytes) {
      throw inputError(`Explicit file exceeds the ${maxBytes}-byte limit: ${path}`, {
        path,
        max_bytes: maxBytes,
        size: stat.size,
      });
    }
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= maxBytes) {
      const wanted = Math.min(64 * 1024, maxBytes + 1 - total);
      if (wanted <= 0) break;
      const buffer = Buffer.alloc(wanted);
      const { bytesRead } = await handle.read(buffer, 0, wanted, null);
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      total += bytesRead;
      if (total > maxBytes) {
        throw inputError(`Explicit file exceeds the ${maxBytes}-byte limit: ${path}`, {
          path,
          max_bytes: maxBytes,
        });
      }
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function readBoundedStdin(io: CliIO, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of io.stdin) {
    const buffer =
      typeof chunk === 'string'
        ? Buffer.from(chunk, 'utf8')
        : Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > maxBytes) {
      io.stdin.pause();
      throw inputError(`Standard input exceeds the ${maxBytes}-byte limit.`, {
        max_bytes: maxBytes,
      });
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}

export function decodeUtf8(buffer: Buffer, source: string): string {
  if (buffer.includes(0)) {
    throw inputError(`${source} appears to be binary (NUL byte found); only UTF-8 text is accepted.`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw inputError(`${source} is not valid UTF-8 text.`);
  }
}

export function assertTotalInputBudget(totalBytes: number, maxBytes: number): void {
  if (totalBytes > maxBytes) {
    throw inputError(`Combined explicit input exceeds the ${maxBytes}-byte limit.`, {
      max_total_bytes: maxBytes,
      total_bytes: totalBytes,
    });
  }
}

export async function writePrivateFile(
  io: CliIO,
  path: string,
  content: string,
  options: { overwrite?: boolean } = {},
): Promise<void> {
  const resolved = resolveUserPath(io, path);
  const handle = await open(resolved, options.overwrite ? 'w' : 'wx', 0o600).catch(
    (error: unknown) => {
      throw inputError(`Cannot create explicit output file: ${path}`, {
        path,
        reason: (error as NodeJS.ErrnoException).code ?? 'open_failed',
      });
    },
  );
  try {
    await handle.chmod(0o600).catch(() => undefined);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close().catch(() => undefined);
  }
}