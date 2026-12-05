#!/usr/bin/env node
/**
 * Verify the small runtime dependency surface, exact pre-release SDK pin and
 * approved licenses of every installed production/optional dependency.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const allowed = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
]);
const failures = [];

function licenseAllowed(expression) {
  const normalized = expression.trim().replace(/^\(/, '').replace(/\)$/, '');
  if (allowed.has(normalized)) return true;
  if (normalized.includes(' OR ')) {
    return normalized.split(' OR ').some((part) => licenseAllowed(part));
  }
  if (normalized.includes(' AND ')) {
    return normalized.split(' AND ').every((part) => licenseAllowed(part));
  }
  return false;
}

if (pkg.name !== '@ninetwos-/cli') failures.push(`unexpected package name ${pkg.name}`);
if (pkg.license !== 'MIT') failures.push('CLI license must be MIT');
if (pkg.engines?.node !== '>=22') failures.push('CLI must declare Node.js >=22');
if (pkg.dependencies?.['@ninetwos-/sdk'] !== '0.1.0-pre.0') {
  failures.push('The intended @ninetwos-/sdk pre-release dependency must be declared exactly');
}
const expectedRuntime = new Set(['@ninetwos-/sdk']);
for (const name of Object.keys(pkg.dependencies ?? {})) {
  if (!expectedRuntime.has(name)) failures.push(`unexpected runtime dependency: ${name}`);
}
const expectedOptional = new Set(['@napi-rs/keyring']);
for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
  if (!expectedOptional.has(name)) failures.push(`unexpected optional dependency: ${name}`);
}
const serialized = JSON.stringify(pkg);
if (/(?:\/Users\/|\/private\/var\/|\/tmp\/|file:)/.test(serialized)) {
  failures.push('package.json contains a machine-specific path');
}

const queue = [
  { name: '@ninetwos-/sdk', optional: false },
  { name: '@napi-rs/keyring', optional: true },
];
const seen = new Set();
let checked = 0;
while (queue.length > 0) {
  const current = queue.shift();
  if (!current || seen.has(current.name)) continue;
  seen.add(current.name);
  const manifestPath = join(root, 'node_modules', ...current.name.split('/'), 'package.json');
  if (!existsSync(manifestPath)) {
    if (!current.optional) failures.push(`${current.name} is not installed`);
    continue;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const license = typeof manifest.license === 'string' ? manifest.license : manifest.license?.type;
  if (!license) failures.push(`${current.name}@${manifest.version} has no license`);
  else if (!licenseAllowed(license)) {
    failures.push(`${current.name}@${manifest.version} has unapproved license ${license}`);
  }
  checked += 1;
  for (const [name, optional] of [
    ...Object.keys(manifest.dependencies ?? {}).map((name) => [name, false]),
    ...Object.keys(manifest.optionalDependencies ?? {}).map((name) => [name, true]),
  ]) {
    if (!seen.has(name)) queue.push({ name, optional });
  }
}

if (failures.length > 0) {
  console.error('Dependency verification failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `Dependency verification passed: @ninetwos-/sdk pinned, ${checked} installed production/optional packages have approved licenses.`,
);
console.log(
  'Native keyring packages are checked by their npm license declarations; upstream third-party notices remain in their platform packages.',
);