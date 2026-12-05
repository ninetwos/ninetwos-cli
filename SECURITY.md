# Security policy

## Reporting

Report suspected vulnerabilities privately to the NineTwo's security team
through the repository's security advisory channel. Do not include API keys,
customer content, or operation payloads in a public issue.

## Credential handling

- Preferred automation path: `NINETWOS_API_KEY` from the process environment.
- Interactive/local path: OS keychain through `@napi-rs/keyring`.
- Headless fallback: an explicitly selected, unencrypted `0600` config file.
  This is a permissions-based fallback, not a claim of encryption at rest.
- No API key is accepted as a positional argument or printed to stdout/stderr.
- Config writes are atomic and use owner-only permissions. Existing config
  files with group/other permissions or symlink paths are rejected.
- SDK errors are normalized and redacted; request headers are never logged.

## Explicit-input security review

The review command is not an autonomous agent. It has no shell, tool-calling,
repository discovery, directory traversal, or arbitrary network capability.
Only caller-named files/content/stdin are read, with per-source and aggregate
bounds. The CLI's only network destination is the configured NineTwo's API
origin through the SDK. HTTPS is required except for loopback development.

## Safe operation identity

The SDK owns idempotency canonicalization, safe retry classification, and
recovery. The CLI never creates a fresh logical identity after an ambiguous
outcome. Operation files are owner-only and contain the canonical request
payload, so callers must treat them as sensitive artifacts.

## Supported versions

The latest released version receives security fixes. Older releases may be
superseded; see the repository's release history.
