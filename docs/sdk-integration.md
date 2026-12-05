# SDK integration notes

## Qualified source used for DE-04

- Repository: `ninetwos/ninetwos-node`
- Branch: `de-01b/initial-sdk`
- Commit: `41aa8bfa9cb9545152691de32527a21b28cc509e`
- Package/version: `@ninetwos-/sdk@0.1.0-pre.0`
- Final scoped tarball SHA-256: `fbcf0fdab749352b6eb6bdf986e9bcbd314204787345ee721e767591299769ba`
- Runtime target: Node.js 22+, ESM

The SDK was cloned and built separately. Its source tree was not modified.
`41aa8bf` aligns the public metering usage field names with the live contract; the
packed runtime artifact is byte-identical, so the CLI, MCP, and Action all
consume the single artifact checksum above. The CLI's `package.json` declares
the intended release dependency exactly as `0.1.0-pre.0`; local development
and clean-install tests use a tarball packed from the commit above. No local
tarball path is committed.

Reproduce the development install from a separate SDK checkout:

```sh
git clone https://github.com/ninetwos/ninetwos-node.git
cd ninetwos-node
git checkout 41aa8bfa9cb9545152691de32527a21b28cc509e
npm ci
npm run build
npm pack --pack-destination /tmp/ninetwos-sdk-pack

cd /path/to/ninetwos-cli
NINETWOS_SDK_TARBALL=/tmp/ninetwos-sdk-pack/ninetwos--sdk-0.1.0-pre.0.tgz npm run setup:sdk
```

`npm run setup:sdk` installs the SDK with `--no-save` and does not publish.
When `NINETWOS_SDK_DIR` is used, setup verifies that the checkout's `HEAD` is
the qualified commit above and refuses a different source. Tarball-based setup
relies on the caller supplying a tarball packed from that commit.
`npm run pack:test` installs the packed CLI and packed SDK into a fresh
temporary consumer and exercises the installed binary against a local mock
API origin.

## Shared layer used by the CLI

The CLI deliberately does not implement an HTTP client. It uses:

- `NinetwosClient` for configuration, native-fetch transport, HTTPS policy,
  retries, timeouts, and error normalization;
- `models.list()` / `models.retrieve()` for versioned dynamic capabilities;
- `chat.completions.operation()` plus `Operation.execute()`, `stream()`,
  `replay()`, and `recover()` for immutable logical identity;
- `ChatCompletionStream.replayed` / `replay` for a completed streaming
  request that the server resolves from durable state as a normal JSON
  `chat.completion` rather than a live SSE stream;
- `operations.restore()` for portable `PendingOperation` recovery artifacts;
- `requests.retrieve()` for authoritative lifecycle state;
- `usage.list()` for authoritative usage and summaries;
- `recommendedMaxOutputTokens()` for the default output limit when the caller
  did not provide one.

Consequently, the CLI never generates a new idempotency key for an SDK retry,
never blindly retries an ambiguous POST, never alters server usage, and never
hardcodes a model identity or protocol token limit. An explicitly supplied
`--idempotency-key` is passed unchanged for non-interactive operations. SDK
429/pre-dispatch retries and post-dispatch same-key recovery preserve the
canonical body and key.

## CLI-specific policy around the SDK

- Credentials come from `NINETWOS_API_KEY`, a named environment variable, OS
  keychain, or explicit `0600` file fallback. Only the resolved key is passed
  to `NinetwosClient`; it is never printed.
- Read and chat timeouts, retry counts, and recovery deadlines are explicit
  CLI options forwarded to the SDK.
- `--operation-file` stores `PendingOperation` before dispatch; `operations
  recover` and `--resume` restore it and call `Operation.recover()`.
- `--json` writes successful SDK representations to stdout and coded errors
  to stderr with the CLI's stable exit-code mapping. A JSON completed replay
  includes the SDK's `replay` metadata; human streaming output prints the
  stored completion text instead of treating JSON as SSE.
- The SDK's strict structural validation is surfaced as a local input error
  (exit 12): malformed messages, non-boolean stream values, invalid output
  token counts, too many `stop` entries, and invalid parameter types are
  rejected before any HTTP request.
- Security review constructs a message array solely from caller-provided
  sources. It adds no tool definitions, filesystem access, shell calls, or
  autonomous follow-up requests.
