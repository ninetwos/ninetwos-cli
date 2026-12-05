import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolatedEnv, parseJson, runCli, tempDirectory } from './helpers/harness.js';
import { errorEnvelope, MockApi, model, sendJson } from './helpers/mock-api.js';

const api = new MockApi();
before(async () => api.start());
after(async () => api.stop());
beforeEach(() => api.reset());

function configEnv(directory: string, overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return isolatedEnv({
    NINETWOS_CONFIG_DIR: directory,
    NINETWOS_DISABLE_KEYCHAIN: '1',
    ...overrides,
  });
}

test('explicit 0600 file credential fallback configures, verifies, and logs out without printing the key', async () => {
  const directory = tempDirectory();
  const secret = 'ntw_file_fallback_secret';
  api.responder = (request, response) => {
    assert.equal(request.path, '/v1/models');
    assert.equal(request.headers.authorization, `Bearer ${secret}`);
    sendJson(response, 200, { object: 'list', data: [model('verified-model', 41)] });
  };
  const configured = await runCli(
    [
      'auth',
      'configure',
      '--profile',
      'ci',
      '--storage',
      'file',
      '--api-key-stdin',
      '--base-url',
      api.origin,
      '--json',
    ],
    { env: configEnv(directory), input: `${secret}\n` },
  );
  assert.equal(configured.code, 0, configured.stderr);
  assert.equal(configured.stdout.includes(secret), false);
  assert.equal(configured.stderr.includes(secret), false);
  assert.equal(parseJson(configured.stdout).storage, 'file');

  const configPath = join(directory, 'config.json');
  assert.equal(existsSync(configPath), true);
  if (process.platform !== 'win32') {
    assert.equal(statSync(configPath).mode & 0o777, 0o600);
  }
  const stored = parseJson(readFileSync(configPath, 'utf8'));
  assert.equal(stored.profiles.ci.apiKey, secret);
  assert.equal(stored.profiles.ci.baseUrl, api.origin);

  const verified = await runCli(['auth', 'verify', '--profile', 'ci', '--json'], {
    env: configEnv(directory),
  });
  assert.equal(verified.code, 0, verified.stderr);
  const verifiedJson = parseJson(verified.stdout);
  assert.equal(verifiedJson.verified, true);
  assert.equal(verifiedJson.source, 'file');
  assert.equal(verifiedJson.model_count, 1);
  assert.equal(verified.stdout.includes(secret), false);

  const logout = await runCli(['auth', 'logout', '--profile', 'ci', '--json'], {
    env: configEnv(directory),
  });
  assert.equal(logout.code, 0, logout.stderr);
  assert.equal(parseJson(logout.stdout).removed, true);
  const afterLogout = readFileSync(configPath, 'utf8');
  assert.equal(afterLogout.includes(secret), false);
  assert.deepEqual(parseJson(afterLogout).profiles, {});
});

test('auto storage fails closed when no OS keychain exists and writes no config', async () => {
  const directory = tempDirectory();
  const result = await runCli(
    ['auth', 'configure', '--storage', 'auto', '--api-key-stdin', '--json'],
    { env: configEnv(directory), input: 'ntw_should_not_be_written\n' },
  );
  assert.equal(result.code, 12);
  assert.equal(parseJson(result.stderr).error.code, 'keychain_unavailable');
  assert.equal(existsSync(join(directory, 'config.json')), false);
  assert.equal(result.stderr.includes('ntw_should_not_be_written'), false);
});

test('custom environment variable authentication works without config', async () => {
  const directory = tempDirectory();
  const secret = 'ntw_custom_environment_secret';
  api.responder = (_request, response) => {
    sendJson(response, 200, { object: 'list', data: [model('env-model', 29)] });
  };
  const verified = await runCli(
    ['auth', 'verify', '--api-key-env', 'MY_AUTOMATION_KEY', '--json'],
    {
      env: configEnv(directory, {
        MY_AUTOMATION_KEY: secret,
        NINETWOS_BASE_URL: api.origin,
      }),
    },
  );
  assert.equal(verified.code, 0, verified.stderr);
  assert.equal(parseJson(verified.stdout).source, 'environment');
  assert.equal(verified.stdout.includes(secret), false);

  const configured = await runCli(
    [
      'auth',
      'configure',
      '--storage',
      'file',
      '--api-key-env',
      'MY_AUTOMATION_KEY',
      '--base-url',
      api.origin,
      '--json',
    ],
    {
      env: configEnv(directory, { MY_AUTOMATION_KEY: secret }),
    },
  );
  assert.equal(configured.code, 0, configured.stderr);
  assert.equal(configured.stdout.includes(secret), false);
  assert.equal(configured.stderr.includes(secret), false);
});

test('api key file source supports non-interactive setup', async () => {
  const directory = tempDirectory();
  const keyFile = join(directory, 'key.txt');
  const secret = 'ntw_file_source_secret';
  writeFileSync(keyFile, `${secret}\n`, { mode: 0o600 });
  const result = await runCli(
    ['auth', 'configure', '--storage', 'file', '--api-key-file', keyFile, '--json'],
    { env: configEnv(directory) },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.includes(secret), false);
  assert.equal(parseJson(readFileSync(join(directory, 'config.json'), 'utf8')).profiles.default.apiKey, secret);
});

test('error output redacts known and bearer-shaped secrets and remains valid JSON', async () => {
  const secret = 'ntw_super_secret_redaction_key';
  api.responder = (_request, response) => {
    sendJson(
      response,
      401,
      errorEnvelope('invalid_key', `credential ${secret} was rejected; Authorization: Bearer ${secret}`),
    );
  };
  const result = await runCli(['models', 'list', '--json'], {
    env: isolatedEnv({
      NINETWOS_API_KEY: secret,
      NINETWOS_BASE_URL: api.origin,
    }),
  });
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.includes(secret), false);
  const parsed = parseJson(result.stderr);
  assert.equal(parsed.error.code, 'invalid_key');
  assert.match(parsed.error.message, /\[REDACTED\]/);
});

test('refuses group-readable config files', async () => {
  if (process.platform === 'win32') return;
  const directory = tempDirectory();
  writeFileSync(
    join(directory, 'config.json'),
    JSON.stringify({ version: 1, currentProfile: 'default', profiles: {} }),
    { mode: 0o644 },
  );
  const result = await runCli(['models', 'list', '--json'], {
    env: configEnv(directory, {
      NINETWOS_API_KEY: '',
      NINETWOS_BASE_URL: api.origin,
    }),
  });
  assert.equal(result.code, 12);
  assert.equal(parseJson(result.stderr).error.code, 'invalid_configuration');
});
