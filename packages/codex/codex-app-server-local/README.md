# @deepseek-ai/dsh-codex-app-server-local

English | [中文](README.zh.md)

Local provider for the Codex collaboration seam: a lazily spawned `codex app-server --stdio` child, the `initialize`→`initialized`→`account/read` handshake, thread start/resume and turn lifecycle, projected events, Harness-routed approval decisions, and whole-tree teardown.

## Configuration

```yaml
- id: codex-app-server-local
  name: '@deepseek-ai/dsh-codex-app-server-local'
  config:
    # Required: the verified absolute path of this deployment's codex binary (never a PATH guess)
    codexBin: 'C:\\Users\\<you>\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'
    env: {}
    requestTimeoutMs: 30000
    disposeGraceMs: 3000
```

| Key | Default | Meaning |
|---|---|---|
| `codexBin` | none (required) | Absolute path; a non-absolute value fails at load |
| `env` | `{}` | Explicit child environment layered after the subprocess seam's scrub |
| `requestTimeoutMs` | unset | Per JSON-RPC request timeout in milliseconds (positive) |
| `disposeGraceMs` | unset | Grace between process-tree termination tiers (positive) |
| `model` | unset | Deployment-pinned model override applied to every turn |

## Behavior

- The child spawns on first `account()`/`delegate()`; a failed handshake terminates and errors without a restart loop.
- First-release request whitelist: `initialize`, `account/read`, `account/rateLimits/read`, `model/list`, `configRequirements/read`, `skills/list`, `thread/start`, `thread/resume`, `thread/read`, `thread/list`, `thread/unsubscribe`, `turn/start`, `turn/steer`, `turn/interrupt`, `review/start`. Non-whitelisted methods are rejected locally, never sent on the wire.
- Every delegation pins `approvalPolicy: on-request` and the stated read-only/workspace-write sandbox; `danger-full-access` and `never` are unavailable.
- Server-initiated approval requests (command/fileChange/permissions) route through the run-level handler and answer under the originating JSON-RPC id; without a handler every decision is `decline` (fail closed).
- Notifications arriving before the `turn/start` response are buffered per thread and replayed once the run exists — out-of-order frames are never dropped.
- An app-server crash settles every active run `failed` and never auto-replays. Disposal interrupts active turns, closes the transport, and waits for whole-tree exit.

## Known Limitations and Deferred Work

- Account change notifications (`account/updated`, `account/rateLimits/updated`) do not refresh the cached summary; it is read once at handshake.
- `codex_status` reports `rateLimitUsedPercent: null` until a later release consumes `account/rateLimits/read`.
- The protocol evidence pins codex-cli 0.147.0 (generated artifacts under `tests/fixtures/protocol/`); upgrading Codex requires regenerating and re-checking them.
