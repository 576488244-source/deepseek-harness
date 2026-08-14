# @deepseek-ai/dsh-codex

English | [中文](README.zh.md)

Service Definition for the Codex collaboration seam (`ctx.codex`): the delegation vocabulary, projected run events, closed approval decision set, and terminal results. Providers implement this abstraction (`@deepseek-ai/dsh-codex-app-server-local`); consumers own session mapping, model tools, and presentation (`@deepseek-ai/dsh-tool-codex`).

## Types

| Type | Meaning |
|---|---|
| `CodexDelegationRequest` | One delegation's complete statement: reason, role (analysis/review/implementation), writeOwner (deepseek/codex/none), cwd, scope, expectedOutput, permissionMode (read-only/workspace-write), externalImpact, prompt |
| `CodexRunEvent` | Projected events: plan-delta, agent-message-delta, command-delta, command-completed, file-change-completed, token-usage, approval, status, warning |
| `CodexApprovalRequest` / `CodexApprovalDecision` | Server-initiated approval requests and the closed decisions (accept/acceptForSession/decline/cancel) |
| `CodexRunHandle` | One live run: threadId, turnId, the `events` async iteration, and the `terminal` settlement |
| `CodexTerminalResult` | The authoritative terminal fact: completed/interrupted/failed with finalAnswer, tokens, errorMessage |

## Service

The abstract `CodexRuntime` service provides `account()`, `delegate(request, options)`, `interrupt(threadId, turnId?)`, and `status()`. Implementations must validate server-side facts before delegating, settle `terminal` from the wire's authoritative status, fail closed on unanswered approvals, and terminate the child on disposal.

## Known Limitations and Deferred Work

- No UI projection or durable session events in the first release: the collaboration view and cross-restart thread recovery belong to the follow-up UI release.
- The `off` collaboration mode is implicit (no `tool-codex` mount means no delegation tools); the explicit off/ask/auto-read-only switch is deferred.
