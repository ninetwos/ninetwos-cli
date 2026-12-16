<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ninetwos/ninetwos-docs/main/public/media/ninetwos-white.svg">
    <img alt="NineTwo's" src="https://raw.githubusercontent.com/ninetwos/ninetwos-docs/main/public/media/ninetwos-black.svg" width="220">
  </picture>
</p>

# NineTwo's CLI

The official command-line interface for Zuv. Package: `@ninetwos-/cli`.

[![npm](https://img.shields.io/npm/v/@ninetwos-/cli?label=npm)](https://www.npmjs.com/package/@ninetwos-/cli) [![Node](https://img.shields.io/badge/node-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/) [![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Documentation](https://docs.ninetwos.com) · [Console](https://console.ninetwos.com) · [CLI guide](https://docs.ninetwos.com/docs/cli) · [Releases](https://github.com/ninetwos/ninetwos-cli/releases)

## Installation

```sh
npm install --global @ninetwos-/cli
```

Node.js 22 or newer is required. The package installs both `ninetwos` and
`ninetwos-cli` executables.

## Quick start

```sh
export NINETWOS_API_KEY='ntw_...'

ninetwos auth verify --json
ninetwos models list
ninetwos chat --model zuv-0.5 'Hello'
```

For automation, `NINETWOS_API_KEY` is the preferred credential source. The
optional `NINETWOS_BASE_URL` defaults to `https://api.ninetwos.com`.

## Authentication

### Headless and CI

```sh
export NINETWOS_API_KEY='ntw_...'
ninetwos auth verify --json
```

`--api-key-env NAME` selects a different environment variable. The environment
takes precedence over stored profiles, and secrets are never printed.

### Account and agent operations

Shared agents, executions, Missions and Monitor records are account-scoped and
use a `ntwd_` CLI/device credential, not an inference API key. Start the
browser-based PKCE authorization flow with:

```sh
ninetwos auth login --device-name "build-runner"
# Headless: print the URL instead of opening a browser.
ninetwos auth login --no-browser
```

The CLI listens only on a loopback callback, validates the callback state,
exchanges the one-time handoff code, and stores the resulting device token in
the OS keychain (or an explicitly selected 0600 file backend). For automation
where the token was issued elsewhere:

```sh
export NINETWOS_DEVICE_TOKEN='ntwd_...'
export NINETWOS_BASE_URL='https://api.ninetwos.com'
ninetwos auth verify --credential-type device --json
ninetwos agents list --json
```

`--api-key-env NAME` can select a different variable for these operations.
When both an inference key and a device token are present, choose explicitly
with `ninetwos auth verify --credential-type inference|device`. The device
token is bound to its organization/project by the server; tenant identifiers
are never inferred from caller-controlled local state.

### OS keychain

`ninetwos auth configure` stores the key in macOS Keychain, Windows Credential
Manager, or Linux Secret Service. Non-interactive sources are supported:

```sh
printenv NINETWOS_API_KEY | ninetwos auth configure --api-key-stdin
ninetwos auth configure --api-key-file /explicit/path/key.txt
```

If no OS store exists, explicitly select the `0600` file backend:

```sh
printenv NINETWOS_API_KEY | ninetwos auth configure --storage file --api-key-stdin
```

`--storage auto` and `--storage keychain` fail closed rather than silently
writing plaintext credentials.

## Commands

### Models and dynamic capabilities

```sh
ninetwos models list
ninetwos models list --json
ninetwos models retrieve MODEL_ID --json
```

`retrieve` uses the SDK's discoverable-model lookup. Context window, output
limits, pricing, and feature flags are printed from the server's versioned
capability projection. `null` means the server has no authoritative value.

When `--max-completion-tokens` is omitted for chat/completion/review, the CLI
retrieves the caller-selected model and uses
`capabilities.limits.max_output_tokens.recommended`. If that value is
unknown, the caller must provide an explicit value. There is no built-in
fallback token count or model name. An explicitly supplied token limit is sent
as supplied and remains subject to server-side authorization/validation.

`--reasoning-effort` is a model-defined identifier, not a fixed CLI enum. When
supplied, the CLI retrieves the selected model and requires the value to be in
the discovery `reasoning_efforts` set (for example `none`, `minimal`, `low`,
`medium`, `high`, `xhigh`, `max`, or a future identifier advertised by that
model). Missing discovery metadata, or a value outside the advertised set,
fails explicitly. Omitting the option never invents a universal default.

### Shared agents and executions

```sh
ninetwos agents list
ninetwos agents library
ninetwos agents get AGENT_ID --json
ninetwos agents create --file agent.json
ninetwos agents update AGENT_ID --expected-version 2 --file agent.json
ninetwos agents instantiate security-review --slug my-review
ninetwos agents execute AGENT_ID --prompt 'Review the authorized scope' --model MODEL_ID
ninetwos agents executions list --agent AGENT_ID --json
ninetwos agents executions get EXECUTION_ID
ninetwos agents executions cancel EXECUTION_ID
```

`agent.json` is a `ninetwos.agent/v1` document. The server validates it and
stores an immutable version; queueing an execution creates a real account
record for an authorized worker. It does not represent queued work as running.

### Chat and completion

```sh
# Non-interactive: positional prompt
ninetwos completion --model MODEL_ID --max-completion-tokens 200 'Explain CAP theorem.'

# Non-interactive: piped stdin
printf 'Summarize this text.\n' | ninetwos completion --model MODEL_ID --json

# Explicit files/content, bounded and never discovered recursively
ninetwos chat --model MODEL_ID --file ./design.txt --content 'Focus on failure modes.'

# Streaming content to stdout (server usage is requested automatically)
ninetwos chat --model MODEL_ID --stream 'Write a short poem.'

# Caller-controlled logical identity and durable recovery state
ninetwos completion --model MODEL_ID --idempotency-key order-123 \
  --operation-file ./order-123.operation.json 'Process order 123.'
```

`chat` enters an interactive REPL when stdin and stdout are terminals and no
explicit input was supplied. `completion --interactive` explicitly requests
the same REPL; both commands are non-interactive when input is supplied or
`--no-interactive` is set. `/exit` and `/quit` leave; `/clear` resets history.
In interactive mode a caller-provided idempotency key is a prefix: each turn
uses `KEY-turn-N`, preventing accidental same-key/different-payload reuse.
Interactive `--json` output is JSON Lines (one completion per line) rather
than a single JSON document.

Input sources are combined in this order: positional prompt, `--prompt`,
repeated `--content`, repeated `--file` (or review's positional files), then
piped stdin. `-` means stdin. Each file/stdin source is limited to 1 MiB by
default and all explicit input to 4 MiB by default; callers may lower or raise
these within documented hard bounds using `--max-file-bytes` and
`--max-total-bytes`. Input is read with bounded reads, must be UTF-8 text, and
is never silently truncated. Binary NUL content and directories are rejected.

`--stream` writes only assistant text to stdout. With `--json`, the stream is
consumed through the SDK and one complete JSON completion is emitted, keeping
stdout valid JSON. If the server resolves a previously completed streaming
operation as a durable JSON replay, the CLI prints the stored completion and
includes the SDK's `replay` metadata in `--json` output instead of treating
the response as SSE. `--show-usage` prints server-authoritative token usage to
stderr. The CLI never estimates tokens or charges.

The SDK performs structural validation before any network call. The CLI
surfaces violations as exit 12, including non-boolean stream values,
malformed messages, invalid output token counts, and more than four `stop`
entries.

### Security code review (explicit input only)

```sh
ninetwos review --model MODEL_ID --file src/auth.ts --file src/session.ts
ninetwos security review --model MODEL_ID --format json --json < patch.diff
ninetwos review --model MODEL_ID --content 'char *p = gets(buf);' --label snippet.c
```

The review command sends **only** the content explicitly named by positional
paths, `--file`, `--content`, `--prompt`, or stdin. It does not enumerate
directories, expand globs itself, inspect git, discover adjacent files, read
environment secrets, execute code, or expose tools to the model. A directory
path is an error, not a recursive scan. Shell glob expansion is under the
caller's control and results in explicit paths.

The system prompt tells the model it has no tools and must not claim to have
inspected anything else. `--format json` requests a JSON findings object from
the model; `--json` controls the CLI's outer completion envelope. Review uses
a non-streaming request so the full result is emitted atomically.

### Usage and request status

```sh
ninetwos usage list --from 2026-01-01 --to 2026-01-31 --json
ninetwos requests status REQUEST_UUID --json
ninetwos request REQUEST_UUID          # alias
```

Usage summaries and records are returned exactly as supplied by the server.
Request status is the authority for queued/processing/completed/failed/
cancelled/requires-review state.

### Recovery

```sh
ninetwos operations recover ./order-123.operation.json --json
ninetwos operations replay ./order-123.operation.json --json
ninetwos completion --resume ./order-123.operation.json --json
```

Recovery restores the SDK `PendingOperation`, verifies its canonical payload
digest, and uses request status plus same-key replay. It never creates a new
logical operation. `replay` directly replays; `recover` polls the
authoritative lifecycle first.

`--operation-file PATH` writes a `0600` pending operation before dispatch and
updates it with request identity after the response. Existing files are not
overwritten without `--force`. `--recovery-file PATH` writes state after an
ambiguous failure. These files contain the canonical request payload, which
may include sensitive source text; protect and delete them appropriately.
JSON error output also includes the complete portable operation state when
available; human output only prints recovery guidance.

## Timeouts, retries, and exit codes

The CLI passes explicit policy to the SDK:

- read commands: 30 second header/request timeout;
- chat/review: 10 minute header/request timeout, 60 second stream-idle timeout;
- recovery: 30 second deadline;
- at most 2 retries, with SDK-classified pre-dispatch connection failures and
  HTTP 429 handling only. Ambiguous POST outcomes are recovered with the same
  idempotency key, never blindly retried with a new key.

Override with `--timeout-ms` (or `--timeout`), `--headers-timeout-ms`,
`--stream-idle-timeout-ms`, `--recovery-timeout-ms`, `--max-retries`,
`--retry-base-delay-ms`, `--retry-max-delay-ms`, `--no-retry-429`, and
`--no-retry-connection`.

Exit codes are stable:

| Code | Meaning |
| ---: | --- |
| 0 | success |
| 1 | unexpected error |
| 2 | command usage error |
| 3 | missing/invalid authentication |
| 4 | permission denied |
| 5 | model/request not found |
| 6 | idempotency/terminal conflict |
| 7 | rate limited |
| 8 | insufficient funds/payment required |
| 9 | timeout |
| 10 | connection/service/server failure |
| 11 | outcome unresolved; recovery required |
| 12 | invalid input or local configuration |
| 130 | local interruption/abort |

JSON success data goes to stdout. JSON errors go to stderr as
`{"error":{"code","message","exit_code",...}}` so pipelines never confuse an
error with a result. Error messages and details redact known API keys, bearer
values, and sensitive field names. The CLI never prints request headers.

## Development and verification

```sh
npm run typecheck
npm test                 # offline mock-backed HTTP/CLI tests
npm run build
npm run test:built       # built artifact smoke test
npm run verify:deps      # runtime surface + licenses
npm run pack:test        # clean tarball install and SDK integration
npm run ci               # all of the above
```

Tests use local HTTP servers only. They cover command parsing, JSON output,
exit codes, stdin, idempotency key reuse across safe retries, recovery,
error/conflict mapping, dynamic capability limits, credential fallback and
permissions, secret redaction, bounded input, and explicit-only security
review. Build tests pack the CLI, install it into a clean temporary project
with the pinned SDK tarball, and invoke the installed binary.

### Dependency and license choices

The CLI is MIT licensed. Runtime dependencies are intentionally limited to the
exact `@ninetwos-/sdk` and the optional native
`@napi-rs/keyring` (MIT). SDK runtime dependencies remain empty. TypeScript,
`tsx`, and Node types are development-only. `verify:deps` checks the installed
production/optional tree for approved MIT/Apache/BSD/ISC/0BSD-style licenses
and rejects undeclared runtime dependencies or machine-specific package paths.

The keyring package's platform binaries include their own upstream
`LICENSE.third-party.md` notices. In particular, its Linux binary documents the
vendored libdbus dual license (`AFL-2.1 OR GPL-2.0-or-later`); those notices
remain in the installed optional platform package. The CLI does not relicense
or strip third-party components. Review those notices before redistribution.

## Current limitations

- The CLI does not deploy or manage production inference capacity.
- There is no background daemon, shell execution, autonomous agent loop,
  repository indexing, or implicit filesystem discovery.
- Interactive mode is intentionally minimal and line-oriented.
- The CLI does not calculate token counts, prices, charges, or settlement
  outcomes; those remain server-authoritative.

## Support and security

- [Documentation](https://docs.ninetwos.com/docs/cli)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Support](SUPPORT.md)

## License

MIT © NineTwo's. See [LICENSE](LICENSE).
