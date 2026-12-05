#!/usr/bin/env node
/**
 * Build, pack, clean-install and exercise the exact publish artifact.
 *
 * Requires NINETWOS_SDK_TARBALL or NINETWOS_SDK_DIR so the clean-install
 * test uses the exact SDK build selected by the caller.
 * Never publishes and never writes outside a temporary directory.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNpm } from './lib/npm.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'ninetwos-cli-pack-'));
const consumer = join(temp, 'consumer');
mkdirSync(consumer);

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 120_000,
    ...options,
  });
}


function fileDependency(path) {
  return `file:${path.replace(/\\/g, '/')}`;
}

function runNpmCommand(args, options = {}) {
  return runNpm(args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 120_000,
    ...options,
  });
}

function runAsync(command, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? root,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectRun(new Error(`Timed out: ${command} ${args.join(' ')}`));
    }, options.timeout ?? 30_000);
    child.stdout.on('data', (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => stderr.push(Buffer.from(chunk)));
    child.on('error', (error) => {
      clearTimeout(timer);
      rejectRun(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const out = Buffer.concat(stdout).toString('utf8');
      const err = Buffer.concat(stderr).toString('utf8');
      if (code === 0) {
        resolveRun(out);
      } else {
        const error = new Error(`Command exited ${code}: ${command} ${args.join(' ')}\n${err}`);
        error.status = code;
        error.stdout = out;
        error.stderr = err;
        rejectRun(error);
      }
    });
    child.stdin.end(options.input ?? '');
  });
}

function allFiles(directory) {
  const output = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...allFiles(path));
    else output.push(path);
  }
  return output;
}

let server;
try {
  runNpmCommand(['run', 'build']);
  const pack = JSON.parse(runNpmCommand(['pack', '--json', '--pack-destination', temp]))[0];
  assert.equal(pack.filename, 'ninetwos--cli-0.1.0.tgz');
  const cliTarball = join(temp, pack.filename);
  const files = pack.files.map((file) => file.path);
  for (const required of [
    'dist/cli.js',
    'dist/index.js',
    'dist/index.d.ts',
    'package.json',
    'README.md',
    'SECURITY.md',
    'DISCLOSURE',
    'docs/sdk-integration.md',
    'LICENSE',
  ]) {
    assert.ok(files.includes(required), `missing ${required}`);
  }
  if (process.platform !== 'win32') {
    const cliArtifact = pack.files.find((file) => file.path === 'dist/cli.js');
    assert.ok(cliArtifact && (cliArtifact.mode & 0o111) !== 0, 'CLI bin must be executable');
  }
  for (const forbidden of ['src/', 'test/', 'test-built/', '.github/', '.env']) {
    assert.ok(!files.some((file) => file.startsWith(forbidden)), `unexpected ${forbidden} in package`);
  }

  const extract = join(temp, 'extract');
  mkdirSync(extract);
  run('tar', ['-xzf', cliTarball, '-C', extract]);
  for (const file of allFiles(extract)) {
    const content = readFileSync(file, 'utf8');
    assert.ok(!/ghp_[A-Za-z0-9]+/.test(content), `GitHub token shape in ${file}`);
    assert.ok(!/github_pat_[A-Za-z0-9_]+/.test(content), `GitHub token shape in ${file}`);
    assert.ok(!/\/Users\//.test(content), `user path in ${file}`);
    assert.ok(!/\/private\/var\//.test(content), `machine path in ${file}`);
    assert.ok(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content), `private key in ${file}`);
  }
  const packedPkg = JSON.parse(readFileSync(join(extract, 'package', 'package.json'), 'utf8'));
  assert.deepEqual(packedPkg.contentPolicy, { class: 'dual-use' });
  assert.equal(packedPkg.name, '@ninetwos-/cli');
  assert.equal(packedPkg.version, '0.1.0');
  assert.equal(packedPkg.license, 'MIT');
  assert.equal(packedPkg.engines.node, '>=22');
  assert.equal(packedPkg.dependencies['@ninetwos-/sdk'], '0.1.0');
  assert.equal(packedPkg.dependencies['@ninetwos-/sdk'].startsWith('file:'), false);

  let sdkTarball = process.env.NINETWOS_SDK_TARBALL;
  if (!sdkTarball && process.env.NINETWOS_SDK_DIR) {
    const sdkPack = JSON.parse(
      runNpmCommand(['pack', '--json', '--pack-destination', temp], {
        cwd: resolve(process.env.NINETWOS_SDK_DIR),
      }),
    )[0];
    sdkTarball = join(temp, sdkPack.filename);
  }
  if (!sdkTarball || !existsSync(sdkTarball)) {
    throw new Error('Set NINETWOS_SDK_TARBALL or NINETWOS_SDK_DIR for the clean-install test.');
  }
  assert.equal(basename(sdkTarball), 'ninetwos--sdk-0.1.0.tgz');

  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify(
      {
        name: 'ninetwos-cli-pack-consumer',
        private: true,
        type: 'module',
        dependencies: {
          '@ninetwos-/cli': fileDependency(cliTarball),
          '@ninetwos-/sdk': fileDependency(sdkTarball),
          '@napi-rs/keyring': pkg.optionalDependencies['@napi-rs/keyring'],
        },
      },
      null,
      2,
    ),
  );
  runNpmCommand(['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: consumer });

  const installedCli = join(consumer, 'node_modules', '@ninetwos-', 'cli');
  const installedSdk = join(consumer, 'node_modules', '@ninetwos-', 'sdk');
  assert.equal(JSON.parse(readFileSync(join(installedCli, 'package.json'), 'utf8')).name, '@ninetwos-/cli');
  assert.equal(JSON.parse(readFileSync(join(installedSdk, 'package.json'), 'utf8')).name, '@ninetwos-/sdk');
  assert.equal(JSON.parse(readFileSync(join(installedCli, 'package.json'), 'utf8')).version, '0.1.0');
  assert.equal(JSON.parse(readFileSync(join(installedSdk, 'package.json'), 'utf8')).version, '0.1.0');
  const bin = join(installedCli, 'dist', 'cli.js');
  assert.match(run(process.execPath, [bin, '--version']), /@ninetwos-\/cli 0\.1\.0/);

  const requests = [];
  server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: request.method, url: request.url, headers: request.headers, body });
      if (request.url === '/v1/models') {
        const payload = JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'installed-model',
              object: 'model',
              owned_by: 'test',
              capabilities: {
                version: '1',
                limits: {
                  context_window: { profile: 24680, serving: 24781, effective: 24680 },
                  max_output_tokens: {
                    profile: 37,
                    serving: 74,
                    effective: 37,
                    recommended: 37,
                  },
                },
                features: {
                  streaming: true,
                  cancellation: true,
                  execution_lookup: true,
                  tool_calls: false,
                  reasoning_effort: null,
                },
              },
            },
          ],
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(payload);
        return;
      }
      if (request.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body);
        const payload = JSON.stringify({
          id: '55555555-5555-4555-8555-555555555555',
          object: 'chat.completion',
          created: 1,
          model: parsed.model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'installed cli response' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
        });
        response.writeHead(200, {
          'content-type': 'application/json',
          'x-request-id': '55555555-5555-4555-8555-555555555555',
        });
        response.end(payload);
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'not_found', message: 'not found' } }));
    });
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const configDir = join(temp, 'config');
  mkdirSync(configDir);
  const cliEnv = {
    ...process.env,
    NINETWOS_API_KEY: 'ntw_installed_cli_smoke',
    NINETWOS_BASE_URL: origin,
    NINETWOS_CONFIG_DIR: configDir,
    NINETWOS_DISABLE_KEYCHAIN: '1',
  };
  const result = await runAsync(
    process.execPath,
    [
      bin,
      'completion',
      '--model',
      'installed-model',
      '--idempotency-key',
      'installed-smoke',
      '--timeout-ms',
      '10000',
      '--json',
      'installed hello',
    ],
    { env: cliEnv },
  );
  const output = JSON.parse(result);
  assert.equal(output.choices[0].message.content, 'installed cli response');
  const chat = requests.find((request) => request.url === '/v1/chat/completions');
  assert.equal(chat.headers['idempotency-key'], 'installed-smoke');
  assert.equal(JSON.parse(chat.body).max_completion_tokens, 37);
  assert.equal(JSON.parse(chat.body).model, 'installed-model');

  const configured = await runAsync(
    process.execPath,
    [
      bin,
      'auth',
      'configure',
      '--storage',
      'file',
      '--api-key-stdin',
      '--base-url',
      origin,
      '--json',
    ],
    {
      env: { ...cliEnv, NINETWOS_API_KEY: '' },
      input: 'ntw_installed_file_secret\n',
    },
  );
  assert.equal(JSON.parse(configured).storage, 'file');
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(configDir, 'config.json')).mode & 0o777, 0o600);
  }
  console.log(`Pack/clean-install verification passed (${files.length} packaged files).`);
} finally {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(() => resolveClose()));
  }
  rmSync(temp, { recursive: true, force: true });
}
