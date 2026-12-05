import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { runNpm } from '../scripts/lib/npm.mjs';

test('npm helper executes on the host platform', () => {
  const version = runNpm(['--version'], { encoding: 'utf8' }).trim();
  assert.match(version, /^\d+\.\d+\.\d+/);
});

test('Windows npm fallback uses cmd.exe without shell interpolation', () => {
  const script = `
    import assert from 'node:assert/strict';
    Object.defineProperty(process, 'platform', { value: 'win32' });
    Object.defineProperty(process, 'execPath', { value: 'C:\\\\missing\\\\node.exe' });
    delete process.env.npm_execpath;
    delete process.env.APPDATA;
    const { npmInvocationForTest } = await import('./scripts/lib/npm.mjs?fallback-test');
    const invocation = npmInvocationForTest([
      'pack',
      '--json',
      '--pack-destination',
      'C:\\\\Temp\\\\a b',
    ], { skipLookup: true });
    assert.equal(invocation.command, process.env.ComSpec || 'cmd.exe');
    assert.deepEqual(invocation.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.equal(
      invocation.args[3],
      'npm pack --json --pack-destination "C:\\\\Temp\\\\a b"',
    );
    assert.equal(invocation.options.windowsVerbatimArguments, true);
    assert.throws(
      () => npmInvocationForTest(['bad&arg'], { skipLookup: true }),
      /metacharacter/,
    );
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.equal(output, '');
});