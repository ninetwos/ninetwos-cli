import { CLI_NAME, CLI_VERSION } from '../version.js';
import type { CliIO } from '../io.js';

export function printVersion(io: CliIO): void {
  io.stdout.write(`${CLI_NAME} ${CLI_VERSION}\n`);
}

export function printHelp(io: CliIO): void {
  io.stdout.write(`${CLI_NAME} ${CLI_VERSION}
Node.js 22+ CLI for the NineTwo's Zuv inference API.

Usage:
  ninetwos auth configure [--profile NAME] [--storage auto|keychain|file]
                          [--api-key-stdin | --api-key-file PATH | --api-key-env NAME]
  ninetwos auth login [--profile NAME] [--storage auto|keychain|file]
                      [--no-browser] [--device-name NAME] [--scopes a,b]
                      [--organization-id UUID --project-id UUID]
  ninetwos auth verify [--profile NAME] [--credential-type inference|device] [--json]
  ninetwos auth logout [--profile NAME] [--json]
  ninetwos models list [--json]
  ninetwos models retrieve <model-id> [--json]
  ninetwos agents list [--json]
  ninetwos agents get <agent-id> [--json]
  ninetwos agents create --file agent.json [--json]
  ninetwos agents execute <agent-id> --prompt TEXT [--model ID]
                              [--reasoning-effort LEVEL] [--json]
  ninetwos agents executions [list|<execution-id>] [--json]
  ninetwos chat [--model ID] [--system TEXT] [--stream] [--json]
                [--idempotency-key KEY] [--operation-file PATH] [prompt ...]
  ninetwos completion [--model ID] [--max-completion-tokens N] [--json]
                      [--interactive] [--idempotency-key KEY] [prompt ...]
  ninetwos review [--model ID] [--format text|json] [--json]
                  [--file PATH ...] [--content TEXT ...] [explicit-file ...]
  ninetwos usage list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--key ID] [--json]
  ninetwos requests status <request-uuid> [--json]
  ninetwos operations recover <operation-file> [--json]
  ninetwos operations replay <operation-file> [--json]

Input:
  chat/completion read a positional prompt, --prompt, repeated --content,
  repeated --file PATH, and/or piped stdin. "-" reads stdin explicitly.
  review reads only explicitly named files/content/stdin; directories are
  rejected and never traversed.

  --max-file-bytes N        Per-file/stdin bound (default 1048576, max 8388608)
  --max-total-bytes N       Combined explicit-input bound (default 4194304,
                            max 16777216)

Automation:
  --json                    Emit JSON data on stdout; JSON errors on stderr
  --idempotency-key KEY     Caller-controlled logical operation identity
  --timeout-ms N            Request/header timeout (read 30000, chat 600000)
  --stream-idle-timeout-ms N
  --recovery-timeout-ms N
  --max-retries N           Safe SDK retries only (0-10, default 2)
  --reasoning-effort LEVEL  Model-defined reasoning level from discovery
  --operation-file PATH     Persist PendingOperation (0600) before dispatch
  --recovery-file PATH      Persist recovery state after an ambiguous outcome
  --resume PATH             Recover using a PendingOperation file
  --api-key-env NAME        Read this environment variable for authentication
  --credential-type TYPE    Verify exactly inference or device credentials
  --base-url URL            HTTPS API origin (loopback HTTP for development)
  --profile NAME            Credential profile (default: current profile)

Credentials:
  NINETWOS_API_KEY is the preferred headless/CI path. NINETWOS_BASE_URL,
  NINETWOS_MODEL, NINETWOS_IDEMPOTENCY_KEY, NINETWOS_PROFILE and
  NINETWOS_CREDENTIAL_STORE=file are also supported. Stored credentials use
  macOS Keychain, Windows Credential Manager, or Linux Secret Service.
  Explicit file fallback is written with mode 0600 and no custom encryption.
  Agent/account operations use NINETWOS_DEVICE_TOKEN (ntwd_...) instead of an
  inference API key; --api-key-env can select a different variable.

Exit codes:
  0 success       1 unexpected   2 usage         3 authentication
  4 permission    5 not found    6 conflict      7 rate limited
  8 payment       9 timeout     10 service       11 recovery required
  12 input/config 130 interrupted

Run "ninetwos --version" for the version. Documentation: README.md.
`);
}
