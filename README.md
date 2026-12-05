# @ninetwos-/cli

Node.js 22+ TypeScript CLI for the NINETWO's Zuv inference API. It is a
thin, automation-friendly consumer of the pre-release
[`@ninetwos-/sdk`](https://github.com/ninetwos/ninetwos-node): all HTTP,
timeouts, safe retries, idempotency, streaming, errors, and recovery go through
the SDK's shared transport/operation layer.

> Pre-release `0.1.0-pre.0`. This package is not published. The intended
> release dependency is `@ninetwos-/sdk@0.1.0-pre.0`; local development uses a
> packed SDK tarball. There is no default model identity and no hardcoded
> context/output token limit.

## Install and build from source

Requirements: Node.js 22 or newer and npm.

```sh
# Point at the pinned SDK checkout or a tarball packed from it.
NINETWOS_SDK_DIR=/path/to/ninetwos-node npm run setup:sdk
npm run typecheck
npm test
npm run build
npm run test:built
npm run verify:deps
npm run pack:test
```

`scripts/setup-sdk.mjs` accepts `NINETWOS_SDK_DIR`,
`NINETWOS_SDK_TARBALL`, `--sdk-dir`, or `--sdk-tarball`. It installs the
unpublished SDK with `--no-save` and does not write machine-specific paths or
publish anything. `package.json` retains the intended release dependency.
`package-lock.json` is deliberately not committed while the SDK is
unpublished; dependency verification checks the installed production tree.

For a global-style local smoke test after building:

```sh
node dist/cli.js --version
node dist/cli.js models list --json
```

## Authentication and credential storage

### Headless/CI (preferred)

Set `NINETWOS_API_KEY` in the process environment. Optionally set
`NINETWOS_BASE_URL`. No disk credential is required and no secret is printed.

```sh
export NINETWOS_API_KEY='…'
export NINETWOS_BASE_URL='https://api.example.com' # optional; HTTPS required
ninetwos auth verify --json
ninetwos models list --json
```

`--api-key-env NAME` selects a different environment variable for a command.
`NINETWOS_API_KEY` takes precedence over a stored profile, so automation is
explicit and reproducible.

### OS keychain

`ninetwos auth configure` stores the API key with
[`@napi-rs/keyring`](https://www.npmjs.com/package/@napi-rs/keyring):

- macOS: Keychain Services;
- Windows: Credential Manager;
- Linux: Secret Service (GNOME Keyring, KWallet, or compatible).

Linux is explicitly pinned to Secret Service; the CLI does not silently use a
non-persistent kernel keyring. The keychain account is the profile name.
`NINETWOS_DISABLE_KEYCHAIN=1` is available for tests/diagnostics to simulate an
unavailable OS store; it never enables plaintext fallback by itself.

Non-interactive key sources are:

```sh
printenv NINETWOS_API_KEY | ninetwos auth configure --api-key-stdin
ninetwos auth configure --api-key-file /explicit/path/key.txt
NINETWOS_API_KEY='…' ninetwos auth configure --api-key-env NINETWOS_API_KEY
```

With no source option on a terminal, the CLI prompts with echo disabled. It
never accepts a secret as a command-line positional argument and never prints
the key, including in `--json`, errors, or verbose diagnostics.

### Explicit secure fallback

If no OS store exists, use the environment path above or explicitly opt into
the file backend:

```sh
ninetwos auth configure --storage file --api-key-stdin
# equivalent for one invocation:
NINETWOS_CREDENTIAL_STORE=file ninetwos auth configure --api-key-stdin
```

`--storage auto` (the default) and `--storage keychain` **fail closed** when
the OS store is unavailable; they do not silently write a plaintext secret.
The file fallback is an explicit unencrypted JSON config with POSIX mode
`0600` (and a private config directory). There is no custom encryption. The
CLI refuses to read a config that is group/other accessible, rejects symlink
config paths, writes atomically, and never prints the stored key.

Config locations:

- `NINETWOS_CONFIG_FILE`, or `NINETWOS_CONFIG_DIR/config.json` when set;
- Windows: `%APPDATA%\ninetwos\config.json`;
- macOS/Linux: `$XDG_CONFIG_HOME/ninetwos/config.json` or
  `~/.config/ninetwos/config.json`.

`auth logout` removes the selected profile's stored credential and metadata.
It cannot unset an environment variable in the parent shell.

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
exact pre-release `@ninetwos-/sdk` and the optional native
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

- No npm publication, release automation, or production deployment is part of
  this pre-release.
- There is no background daemon, shell execution, autonomous agent loop,
  repository indexing, or implicit filesystem discovery.
- Interactive mode is intentionally minimal and line-oriented.
- The CLI does not calculate token counts, prices, charges, or settlement
  outcomes; those remain server-authoritative.

## License

MIT. See [LICENSE](LICENSE) and [SECURITY.md](SECURITY.md).
