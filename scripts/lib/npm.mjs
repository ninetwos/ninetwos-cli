import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';

const isWindows = process.platform === 'win32';

function findNpmCli() {
  const fromLifecycle = process.env.npm_execpath;
  if (fromLifecycle && existsSync(fromLifecycle) && /npm-cli\.js$/i.test(fromLifecycle)) {
    return fromLifecycle;
  }
  const nodeDirectory = dirname(process.execPath);
  const pathCandidates = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) => [
      join(directory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(directory, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ]);
  const candidates = [
    join(nodeDirectory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    resolve(nodeDirectory, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    process.env.APPDATA
      ? join(process.env.APPDATA, 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : undefined,
    ...pathCandidates,
  ];
  return candidates.find(
    (candidate) => candidate !== undefined && existsSync(candidate),
  );
}

/**
 * Quote one argument for the Windows cmd.exe fallback.
 *
 * npm is normally invoked through its JavaScript entry point, which avoids
 * cmd.exe entirely. The fallback rejects characters that cmd would interpret
 * as expansion/control syntax rather than risking shell interpolation of a
 * caller-supplied path or package spec.
 */
function quoteForCmd(argument) {
  if (argument.length === 0) return '""';
  if (/[\r\n"&|<>^%!]/.test(argument)) {
    throw new Error(
      'Refusing to pass a cmd.exe metacharacter through the Windows npm shell fallback. Run this script through npm or set npm_execpath to npm-cli.js.',
    );
  }
  if (!/[\s()]/.test(argument)) return argument;
  let quoted = argument;
  const trailingBackslashes = /(\\+)$/.exec(quoted)?.[1];
  if (trailingBackslashes) quoted += trailingBackslashes;
  return `"${quoted}"`;
}

function invocation(args, options = {}) {
  if (!isWindows) {
    // POSIX can execute the npm shim directly without a shell.
    return { command: 'npm', args, options: {} };
  }

  const npmCli = options.skipLookup ? undefined : findNpmCli();
  if (npmCli) {
    // Node 22 rejects spawning .cmd/.bat directly (EINVAL). Running npm's JS
    // entry point also preserves arguments exactly, without shell quoting.
    return {
      command: process.execPath,
      args: [npmCli, ...args],
      options: {},
    };
  }

  // Last-resort Windows path for direct `node scripts/...` execution when the
  // npm CLI cannot be located. Use an explicit cmd.exe invocation and reject
  // interpolation metacharacters instead of passing untrusted shell text.
  const commandLine = ['npm', ...args.map(quoteForCmd)].join(' ');
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', commandLine],
    options: { windowsVerbatimArguments: true },
  };
}

/** Run npm synchronously with platform-safe process creation. */
export function runNpm(args, options = {}) {
  const selected = invocation(args);
  return execFileSync(selected.command, selected.args, {
    ...options,
    ...selected.options,
  });
}

/** Exposed for focused cross-platform helper tests. */
export function npmInvocationForTest(args, options = {}) {
  return invocation(args, options);
}
