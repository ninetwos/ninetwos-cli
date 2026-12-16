import { parseCommand, jsonRequested } from './args.js';
import { authCommand } from './commands/auth.js';
import { chatCommand } from './commands/chat.js';
import { agentsCommand } from './commands/agents.js';
import { printHelp, printVersion } from './commands/help.js';
import { modelsCommand } from './commands/models.js';
import { operationsCommand } from './commands/operations.js';
import { requestStatusCommand } from './commands/requests.js';
import { reviewCommand } from './commands/review.js';
import { usageCommand } from './commands/usage.js';
import { EXIT_CODES, exitCodeForError, usageError } from './errors.js';
import { envValue, processIO, type CliIO } from './io.js';
import { printCliErrorHint, printError } from './output.js';
import { CLI_NAME, CLI_VERSION } from './version.js';

export { EXIT_CODES, CliError } from './errors.js';
export { CLI_NAME, CLI_VERSION } from './version.js';
export { NapiKeychainAdapter, type KeychainAdapter } from './credentials.js';
export { validateApiKey, validateBaseUrl, type ConfigData, type ProfileConfig } from './config.js';
export { collectExplicitContent } from './content.js';
export {
  advertisedReasoningEfforts,
  parseReasoningEffort,
  resolveReasoningEffort,
} from './reasoning.js';
export { EXIT_CODES as ExitCodes } from './errors.js';

// Kept as a small wrapper so auth commands share the same abort-aware command
// signature without installing signal handlers per command.
async function authDispatch(
  io: CliIO,
  values: Parameters<typeof authCommand>[1],
  rest: string[],
  _signal?: AbortSignal,
): Promise<number> {
  const action = rest[0];
  if (rest.length !== 1 || !action) {
    throw usageError('Usage: ninetwos auth configure|verify|logout [--profile NAME]');
  }
  return authCommand(io, values, action);
}

async function route(
  io: CliIO,
  argv: string[],
  signal: AbortSignal,
): Promise<{ code: number; secrets: string[] }> {
  const { positionals, values } = parseCommand(argv);
  if (values.version === true) {
    printVersion(io);
    return { code: EXIT_CODES.OK, secrets: [] };
  }
  if (values.help === true || positionals.length === 0) {
    printHelp(io);
    return { code: EXIT_CODES.OK, secrets: [] };
  }

  const [command, ...args] = positionals;
  switch (command) {
    case 'auth':
      return { code: await authDispatch(io, values, args, signal), secrets: [] };
    case 'models':
    case 'model':
      return { code: await modelsCommand(io, values, args), secrets: [] };
    case 'agents':
    case 'agent':
      return { code: await agentsCommand(io, values, args), secrets: [] };
    case 'chat':
      return {
        code: await chatCommand(io, values, args, { mode: 'chat', signal }),
        secrets: [],
      };
    case 'completion':
    case 'complete':
      return {
        code: await chatCommand(io, values, args, { mode: 'completion', signal }),
        secrets: [],
      };
    case 'review':
    case 'code-review':
    case 'security-review':
      return { code: await reviewCommand(io, values, args, signal), secrets: [] };
    case 'security': {
      const [securityAction, ...securityArgs] = args;
      if (securityAction !== 'review') {
        throw usageError('Usage: ninetwos security review [options] <explicit-file ...>');
      }
      return { code: await reviewCommand(io, values, securityArgs, signal), secrets: [] };
    }
    case 'usage':
      return { code: await usageCommand(io, values, args), secrets: [] };
    case 'status':
      return {
        code: await requestStatusCommand(io, values, ['status', ...args]),
        secrets: [],
      };
    case 'requests':
    case 'request': {
      if (command === 'request' && args[0] && !['get', 'retrieve', 'status'].includes(args[0])) {
        return {
          code: await requestStatusCommand(io, values, ['status', ...args]),
          secrets: [],
        };
      }
      return { code: await requestStatusCommand(io, values, args), secrets: [] };
    }
    case 'operations':
      return { code: await operationsCommand(io, values, args, signal), secrets: [] };
    case 'recover':
      return {
        code: await operationsCommand(io, values, ['recover', ...args], signal),
        secrets: [],
      };
    case 'replay':
      return {
        code: await operationsCommand(io, values, ['replay', ...args], signal),
        secrets: [],
      };
    default:
      throw usageError(`Unknown command: ${command}`, {
        hint: 'Run `ninetwos --help` for the supported command list.',
      });
  }
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  io: CliIO = processIO(),
): Promise<number> {
  const controller = new AbortController();
  const onSigint = () => controller.abort(new Error('Interrupted by SIGINT'));
  process.once('SIGINT', onSigint);
  const secrets = io.secrets ?? (io.secrets = []);
  secrets.length = 0;
  const ambient = envValue(io, 'NINETWOS_API_KEY');
  if (ambient) secrets.push(ambient);
  let json =
    argv.includes('--json') ||
    argv.includes('--output=json') ||
    argv.some((argument, index) => argument === '--output' && argv[index + 1] === 'json');
  try {
    // Parse once to validate --output/--json and populate redaction material.
    const parsed = parseCommand(argv);
    json = jsonRequested(parsed.values);
    const customEnv = parsed.values['api-key-env'];
    if (typeof customEnv === 'string') {
      const secret = envValue(io, customEnv);
      if (secret && !secrets.includes(secret)) secrets.push(secret);
    }
    const result = await route(io, argv, controller.signal);
    return result.code;
  } catch (error) {
    printError(io, error, { json, secrets });
    if (!json && error instanceof Error && error.name === 'CliError') {
      printCliErrorHint(io, error as import('./errors.js').CliError);
    }
    return exitCodeForError(error);
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}
