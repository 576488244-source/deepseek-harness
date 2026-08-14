# @deepseek-ai/dsh-taskboard-link

English | [中文](README.zh.md)

Host plugin binding a Codex collaboration session to a dashi-taskboard execution plan through taskboard's **approved loopback local API** (`/api/local/execution-plans`), and writing the collaboration summary back as a task comment. It never touches taskboard's SQLite directly and never starts a taskboard-side Codex thread (confirmation and acceptance stay taskboard-side human actions).

## Configuration

```yaml
- id: taskboard-link
  name: '@deepseek-ai/dsh-taskboard-link'
  config:
    baseUrl: 'http://127.0.0.1:47823'
    requestTimeoutMs: 10000
    actorName: 'DeepSeek Harness'
```

| Key | Default | Meaning |
|---|---|---|
| `baseUrl` | `http://127.0.0.1:47823` | Taskboard local API root |
| `requestTimeoutMs` | 10000 | Per-request timeout in milliseconds (positive) |
| `actorName` | `DeepSeek Harness` | Author name stamped on comments |

## Commands

- `/codex-task link <taskId>`: calls `POST /api/local/execution-plans` to create a plan draft and durably binds `taskId + planId + updatedAt` as a `codex/taskboard` session event (reconstructable).
- `/codex-task status`: reads the bound plan's current status and risk level.
- `/codex-task report`: writes this session's latest `codex_delegate`/`codex_continue` result summary back as a task comment (taskboard receives only the final summary).

The plugin is optional: unmounted, the Harness and taskboard keep running independently.

## Known Limitations and Deferred Work

- No plan confirmation (`confirm`) or acceptance (`accept`): both stay taskboard-side human actions, so the Harness can never accidentally start a paid execution thread.
- No multi-agent-run persistence (`agent_runs`): one `codex/taskboard` binding per session, never multiple ids spliced into one field.
- Write-back uses the comment API; taskboard's `ai_chat_threads`/`codex_conversation_index` lifecycles are not reused.
