import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { booleanOption, stringOption, type ParsedCommand } from '../args.js';
import { loadConfig, selectedProfile, validateBaseUrl } from '../config.js';
import { configureCredential } from '../credentials.js';
import { EXIT_CODES, CliError, inputError, usageError } from '../errors.js';
import { envValue, writeLine, type CliIO } from '../io.js';
import { printHuman, printJson, printWarning } from '../output.js';

const CALLBACK_TIMEOUT_MS = 5 * 60_000;

function base64url(value: Buffer) {
  return value.toString('base64url');
}

function stateEquals(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function postJson(url: string, body: Record<string, unknown>) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  if (text.length > 65_536) throw new CliError('Authorization server response was too large.', {
    code: 'authorization_failed',
    exitCode: EXIT_CODES.AUTHENTICATION,
  });
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch {
    throw new CliError('Authorization server returned an invalid response.', {
      code: 'authorization_failed',
      exitCode: EXIT_CODES.AUTHENTICATION,
    });
  }
  if (!response.ok) {
    const message = parsed && typeof parsed === 'object' && 'error' in parsed
      ? String((parsed as { error: unknown }).error)
      : `HTTP ${response.status}`;
    throw new CliError(`Authorization failed: ${message}`, {
      code: 'authorization_failed',
      exitCode: EXIT_CODES.AUTHENTICATION,
    });
  }
  return parsed as Record<string, unknown>;
}

function openBrowser(url: string) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function waitForCallback(
  server: ReturnType<typeof createServer>,
  redirectUri: string,
  expectedState: string,
) {
  const target = new URL(redirectUri);
  let settle: ((value: { code: string }) => void) | undefined;
  let fail: ((error: Error) => void) | undefined;
  const result = new Promise<{ code: string }>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  server.on('request', (request, response) => {
    const url = new URL(request.url ?? '/', redirectUri);
    if (url.pathname !== target.pathname) {
      response.writeHead(404).end();
      return;
    }
    const state = url.searchParams.get('state') ?? '';
    const code = url.searchParams.get('code') ?? '';
    const error = url.searchParams.get('error');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end('<!doctype html><title>NineTwo\'s CLI</title><p>Authorization complete. Return to the terminal.</p>');
    if (error) fail?.(new CliError(`Authorization denied: ${error}`, {
      code: 'authorization_failed', exitCode: EXIT_CODES.AUTHENTICATION,
    }));
    else if (!code || !stateEquals(state, expectedState)) fail?.(new CliError('Authorization callback state did not match.', {
      code: 'authorization_failed', exitCode: EXIT_CODES.AUTHENTICATION,
    }));
    else settle?.({ code });
  });
  const timer = setTimeout(() => fail?.(new CliError('Authorization timed out after five minutes.', {
    code: 'authorization_timeout', exitCode: EXIT_CODES.AUTHENTICATION,
  })), CALLBACK_TIMEOUT_MS);
  try {
    return await result;
  } finally {
    clearTimeout(timer);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export async function loginCommand(
  io: CliIO,
  values: ParsedCommand['values'],
): Promise<number> {
  const requestedProfile = stringOption(values, 'profile') ?? envValue(io, 'NINETWOS_PROFILE');
  const { location, data } = await loadConfig(io, stringOption(values, 'config-dir'));
  const profileName = requestedProfile ?? data.currentProfile ?? 'default';
  const existing = data.profiles[profileName];
  const baseUrl = validateBaseUrl(
    stringOption(values, 'base-url') ?? envValue(io, 'NINETWOS_BASE_URL') ?? existing?.baseUrl ?? 'https://api.ninetwos.com',
  );
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const clientState = base64url(randomBytes(32));
  const callback = createServer();
  await new Promise<void>((resolve, reject) => {
    callback.once('error', reject);
    callback.listen(0, '127.0.0.1', () => resolve());
  });
  const address = callback.address();
  if (!address || typeof address === 'string') throw inputError('Could not allocate a loopback callback port.');
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;
  // Attach the loopback listener before opening the browser so an immediate
  // callback cannot race the authorization request.
  const callbackResultPromise = waitForCallback(callback, redirectUri, clientState);

  let start: Record<string, unknown>;
  try {
    start = await postJson(`${baseUrl}/api/auth/cli/start`, {
      redirectUri,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: clientState,
      deviceName: stringOption(values, 'device-name') ?? hostname(),
      platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux',
      ...(stringOption(values, 'organization-id') ? { organizationId: stringOption(values, 'organization-id') } : {}),
      ...(stringOption(values, 'project-id') ? { projectId: stringOption(values, 'project-id') } : {}),
      ...(stringOption(values, 'scopes') ? { scopes: stringOption(values, 'scopes')!.split(',').map(scope => scope.trim()).filter(Boolean) } : {}),
    });
  } catch (error) {
    void callbackResultPromise.catch(() => undefined);
    if (callback.listening) await new Promise<void>((resolve) => callback.close(() => resolve()));
    throw error;
  }
  const authorizationUrl = typeof start.authorizationUrl === 'string' ? start.authorizationUrl : '';
  if (!authorizationUrl) {
    void callbackResultPromise.catch(() => undefined);
    if (callback.listening) await new Promise<void>((resolve) => callback.close(() => resolve()));
    throw new CliError('Authorization server did not return an authorization URL.', {
      code: 'authorization_failed', exitCode: EXIT_CODES.AUTHENTICATION,
    });
  }
  if (booleanOption(values, 'no-browser') !== true) openBrowser(authorizationUrl);
  writeLine(io.stderr, `Open this URL to authorize the CLI:\n  ${authorizationUrl}`);

  const callbackResult = await callbackResultPromise;
  const exchanged = await postJson(`${baseUrl}/api/auth/cli/exchange`, {
    code: callbackResult.code,
    codeVerifier: verifier,
    redirectUri,
  });
  const token = typeof exchanged.token === 'string' ? exchanged.token : '';
  if (!token.startsWith('ntwd_')) throw new CliError('Authorization exchange did not return a device credential.', {
    code: 'authorization_failed', exitCode: EXIT_CODES.AUTHENTICATION,
  });
  const storage = stringOption(values, 'storage') ?? envValue(io, 'NINETWOS_CREDENTIAL_STORE') ?? 'auto';
  if (storage !== 'auto' && storage !== 'keychain' && storage !== 'file') {
    throw usageError('--storage must be one of: auto, keychain, file.');
  }
  const configured = await configureCredential({
    io,
    location,
    data,
    profileName,
    apiKey: token,
    baseUrl,
    storage,
  });
  if (configured.warning) printWarning(io, configured.warning);
  const account = exchanged.account as Record<string, unknown> | undefined;
  const document = {
    configured: true,
    profile: profileName,
    storage: configured.storage,
    credential_type: 'device',
    account,
  };
  if (values.json === true) printJson(io, document, [token]);
  else printHuman(io, `Authorized device profile "${profileName}" using ${configured.storage}.`);
  return EXIT_CODES.OK;
}
