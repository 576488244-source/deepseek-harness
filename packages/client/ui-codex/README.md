# @deepseek-ai/dsh-client-ui-codex

English | [中文](README.zh.md)

Codex collaboration surface, browser half: one tab in the conversation view ring (`conversation.view` registration id `codex-collaboration`) that renders this session's Codex runs live from the `codex` session projection, falling back to the logged `tool/call` / `tool/result` records for sessions opened before the projection shipped.

## Behavior

- The live channel is the `codex` session projection, fed by the throttled `codex/run` snapshots the `tool-codex` consumer appends while a run executes. Each run card shows the thread id, role, write owner, permission mode, external impact, working directory, task text, accumulated plan/message text, completed commands with exit codes, file-change count, token usage, desensitized connection facts, and the final answer or error; in-flight snapshots render as running, and the terminal snapshot (completed / failed / interrupted) is authoritative.
- For sessions without a projection value, the view derives the delegation ledger from `tool/call` / `tool/result` events: every `codex_delegate` / `codex_continue` / `codex_interrupt` / `codex_status` call with reason, role, write owner, permission mode, external impact, working directory, expected output, task text, thread id, and result text.
- The header banner pins the collaboration mode (ask by default) and the quota notice; connection queries and live stop/continue stay model-tool semantics (`codex_status` / `codex_interrupt` / `codex_continue`) — this view issues no Host RPC.
- Every displayed fact comes from the session log (`codex/run` events or tool events), so a page refresh or tab switch restores it completely.

## Model Experience

### Live run panel

#### What the model sees

Nothing directly: this surface renders only already-logged session events, so no new model-visible input or prompt section exists.

#### Token impact

None; the view never enters a model request. The host-side `codex/run` snapshots it consumes add one log event per throttled second per run plus the terminal snapshot.

#### KV Cache impact

None.

## Known Limitations and Deferred Work

- No Host RPC: connection state, rate-limit percentage, and an interrupt button are not in this view (the model tools provide them).
- The explicit `off`/`ask`/`auto-read-only` switch has no UI yet; the banner pins the default ask copy.
- Command output text is truncated to 2000 characters per command in the snapshot (the consumer-side bound in `tool-codex`), and card content does not stream below the 1-second snapshot throttle.
