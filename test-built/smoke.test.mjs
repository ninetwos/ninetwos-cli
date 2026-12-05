import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLI_VERSION, EXIT_CODES } from '../dist/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'dist', 'cli.js');

assert.equal(CLI_VERSION, '0.1.0-pre.0');
assert.equal(EXIT_CODES.OK, 0);
const version = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' });
assert.match(version, /@ninetwos-\/cli 0\.1\.0-pre\.0/);
const help = execFileSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
assert.match(help, /auth configure/);
assert.match(help, /security review|review/);
console.log('Built CLI smoke test passed.');