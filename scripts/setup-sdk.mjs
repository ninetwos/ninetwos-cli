#!/usr/bin/env node
/**
 * Development-only setup for the unpublished, pre-release @ninetwos-/sdk.
 *
 * No machine-specific path is stored in package.json or this script. Provide
 * NINETWOS_SDK_DIR, NINETWOS_SDK_TARBALL, or --sdk-dir/--sdk-tarball.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNpm } from './lib/npm.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SDK_SOURCE_COMMIT = 'bcb5f16702f7f11ea432291978648edb6824262f';
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const sdkDir = option('--sdk-dir') ?? process.env.NINETWOS_SDK_DIR;
let sdkTarball = option('--sdk-tarball') ?? process.env.NINETWOS_SDK_TARBALL;
if (!sdkTarball && sdkDir) {
  const checkout = resolve(sdkDir);
  let actualCommit;
  try {
    actualCommit = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new Error(
      `Unable to verify the SDK checkout at ${checkout}. Use a git checkout of ${SDK_SOURCE_COMMIT} or provide NINETWOS_SDK_TARBALL.`,
    );
  }
  if (actualCommit !== SDK_SOURCE_COMMIT) {
    throw new Error(
      `SDK checkout is ${actualCommit}, expected ${SDK_SOURCE_COMMIT}. Refusing to build the CLI against an unqualified SDK.`,
    );
  }
  const temp = mkdtempSync(join(tmpdir(), 'ninetwos-cli-sdk-pack-'));
  try {
    const packed = runNpm(['pack', '--json', '--pack-destination', temp], {
      cwd: resolve(sdkDir),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const [result] = JSON.parse(packed);
    sdkTarball = join(temp, result.filename);
    const dependencies = [
      sdkTarball,
      `@napi-rs/keyring@${pkg.optionalDependencies['@napi-rs/keyring']}`,
      ...Object.entries(pkg.devDependencies).map(([name, version]) => `${name}@${version}`),
    ];
    runNpm(
      ['install', '--ignore-scripts', '--no-save', '--package-lock=false', ...dependencies],
      { cwd: root, stdio: 'inherit' },
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
} else if (sdkTarball) {
  if (!existsSync(sdkTarball)) throw new Error(`SDK tarball not found: ${sdkTarball}`);
  const dependencies = [
    resolve(sdkTarball),
    `@napi-rs/keyring@${pkg.optionalDependencies['@napi-rs/keyring']}`,
    ...Object.entries(pkg.devDependencies).map(([name, version]) => `${name}@${version}`),
  ];
  runNpm(
    ['install', '--ignore-scripts', '--no-save', '--package-lock=false', ...dependencies],
    { cwd: root, stdio: 'inherit' },
  );
} else {
  console.error(
    'Set NINETWOS_SDK_DIR to a checkout of ninetwos/ninetwos-node at the pinned commit, or NINETWOS_SDK_TARBALL to its packed tarball.',
  );
  process.exit(2);
}
console.log(
  `Installed @ninetwos-/sdk@${pkg.dependencies['@ninetwos-/sdk']} for local development (source ${SDK_SOURCE_COMMIT}).`,
);