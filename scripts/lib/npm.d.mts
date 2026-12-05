import type {
  ExecFileSyncOptions,
  ExecFileSyncOptionsWithStringEncoding,
} from 'node:child_process';

export interface NpmInvocation {
  command: string;
  args: string[];
  options: { windowsVerbatimArguments?: boolean };
}

export function runNpm(
  args: string[],
  options: ExecFileSyncOptionsWithStringEncoding,
): string;
export function runNpm(args: string[], options?: ExecFileSyncOptions): Buffer;
export function npmInvocationForTest(
  args: string[],
  options?: { skipLookup?: boolean },
): NpmInvocation;
