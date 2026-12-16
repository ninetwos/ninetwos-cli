import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const cliEntry = join(root, 'src', 'cli.ts');

export interface CliResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  input?: string | Buffer;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export function tempDirectory(prefix = 'ninetwos-cli-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function isolatedEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NINETWOS_CONFIG_DIR: tempDirectory(),
    NINETWOS_DISABLE_KEYCHAIN: '1',
    NO_COLOR: '1',
  };
  for (const name of [
    'NINETWOS_API_KEY',
    'NINETWOS_BASE_URL',
    'NINETWOS_MODEL',
    'NINETWOS_PROFILE',
    'NINETWOS_CONFIG_FILE',
    'NINETWOS_CREDENTIAL_STORE',
    'NINETWOS_IDEMPOTENCY_KEY',
    'NINETWOS_KEYCHAIN_SERVICE',
    'NINETWOS_API_KEY_FILE',
    'NINETWOS_DEVICE_TOKEN',
  ]) {
    delete env[name];
  }
  return { ...env, ...overrides };
}

export async function runCli(
  args: string[],
  options: RunOptions = {},
): Promise<CliResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', cliEntry, ...args], {
      cwd: root,
      env: options.env ?? isolatedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`CLI timed out after ${options.timeoutMs ?? 15_000}ms: ${args.join(' ')}`));
    }, options.timeoutMs ?? 15_000);
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolveResult({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
    child.stdin.end(options.input ?? '');
  });
}

export function parseJson(text: string): any {
  return JSON.parse(text);
}
