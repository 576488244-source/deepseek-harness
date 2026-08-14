# @deepseek-ai/dsh-tool-codex

English | [中文](README.zh.md)

Model-facing Consumer of the `ctx.codex` collaboration seam: `codex_delegate` / `codex_continue` / `codex_interrupt` / `codex_status` plus the `/codex-mode` session-mode command. The consumer rebuilds server-side facts before calling the provider and routes server-initiated approvals through the shared `ctx.approval` channel.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `maxEventTextChars` | 32000 | Character cap on run-event text collected into the model-visible result per delegation |
| `mode` | `ask` | Deployment-default collaboration mode; a session's `/codex-mode` pins otherwise |
| `maxTurnsPerSession` | 8 | Per-session Codex turn budget; delegations beyond it are rejected |
| `maxTokensPerSession` | 200000 | Per-session accumulated Codex token budget; delegations beyond it are rejected |

## Session mode

`/codex-mode [off|ask|auto-read-only]` appends a durable `codex/mode` session event (last-write-wins). `off` rejects every delegation with zero quota use; `ask` (the default) confirms each delegation through the approval panel with the quota notice; `auto-read-only` admits read-only delegations while every write, command, or network action still requires explicit approval. The mode is reconstructable from the session log.

## Session projection

- The consumer registers the `codex` projection unit (`key: 'codex'`, `stateVersion: 1`) with the session-projection registry: state is the newest-first list of `CodexRunSnapshot`s, last-write-wins per thread id, seeded from the log tail and driven by live events. The browser Codex collaboration view (ui-codex) renders it.
- While a run executes, the consumer appends throttled `codex/run` snapshots — at most one per second per run — so the view tracks the run live; the terminal snapshot (completed / failed / interrupted, with final answer or error and token counts) is authoritative and always appended.
- A snapshot carries desensitized connection facts captured at run start; per-command output in a snapshot is truncated to 2000 characters. The snapshot payload is a session-log record and never enters a model request, so it has zero model-token or KV-cache effect.

## Model Experience

### codex_delegate

#### What the model sees

The tool description states: write_owner must be `codex` for workspace-write; analysis/review roles are always read-only; cwd defaults to the session workspace; the returned thread id binds to this session for `codex_continue`; commands, file changes, and network access inside the Codex turn require user approval and stop without it. The system-prompt section adds the delegation policy: delegate only for independent review, complex code analysis, plan validation, or an explicit user request.

#### Token impact

The result carries the event-stream text (plans, message deltas, commands, file changes) plus the final answer, bounded by `maxEventTextChars`; the binding (thread id) persists into the session log with the result.

#### KV Cache impact

Append-only; new visible content lands after the reusable request prefix.

### codex_continue / codex_interrupt / codex_status

`codex_continue` reuses the bound thread and the last delegation's role, write ownership, and permission mode; `codex_interrupt` idempotently stops the bound thread's active turn; `codex_status` returns desensitized connection, account, rate-limit, and bound-thread facts.

## Known Limitations and Deferred Work

- Session bindings and budget counters are process-local: they vanish on Harness restart (thread ids remain in the session log, so the model can recover them explicitly).
- The explicit cross-worktree write-lease registry is deferred; single-writer control rests on serial tool execution, the provider's write-owner enforcement, and the approval gate.
- The `auto-read-only` switch currently has only the `/codex-mode` command entry; a settings UI is deferred.
