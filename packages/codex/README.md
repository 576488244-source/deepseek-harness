# Codex Group

The DeepSeek × Codex collaboration capability family: Service Definition + local app-server provider + model-facing tool consumer + collaboration view.

| Package | Role | `ctx` key |
|---|---|---|
| [`codex/`](codex/README.md) | Service Definition of the delegation vocabulary, projected events, approval decisions, and terminal results | `ctx.codex` |
| [`codex-app-server-local/`](codex-app-server-local/README.md) | Local `codex app-server --stdio` provider | provides `ctx.codex` |
| [`tool-codex/`](tool-codex/README.md) | Model tools: `codex_delegate` / `codex_continue` / `codex_interrupt` / `codex_status` | — |
| [`taskboard-link/`](taskboard-link/README.md) | Optional host plugin: session-to-execution-plan binding and summary write-back through the taskboard local API | — |
| [`ui-codex/`](../client/ui-codex/README.md) | Collaboration view: a `conversation.view` tab rebuilding delegation records from the session log | — |

The collaboration view's first release is a read-only projection; the live-status Remote and the `off`/`ask`/`auto-read-only` mode switch belong to a later release. This family complements, not replaces, the one-shot Codex subagent backend ([`subagent-codex`](../subagent/subagent-codex/README.md)).
