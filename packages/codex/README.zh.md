# Codex 组

DeepSeek 与 Codex 的协作能力族：Service Definition + 本机 app-server 提供方 + 模型工具消费方 + 协作视图。

| 包 | 角色 | `ctx` 键 |
|---|---|---|
| [`codex/`](codex/README.md) | 委派词汇、投影事件、审批决策与终态的 Service Definition | `ctx.codex` |
| [`codex-app-server-local/`](codex-app-server-local/README.md) | 本机 `codex app-server --stdio` 提供方 | 提供 `ctx.codex` |
| [`tool-codex/`](tool-codex/README.md) | 模型工具：`codex_delegate` / `codex_continue` / `codex_interrupt` / `codex_status` | — |
| [`taskboard-link/`](taskboard-link/README.md) | 可选 host 插件：经 taskboard 本地 API 的会话到执行方案绑定与摘要回写 | — |
| [`ui-codex/`](../client/ui-codex/README.md) | 协作视图：`conversation.view` 标签页，从会话日志重建委派记录 | — |

协作视图的首版为只读投影；实时状态 Remote 与 `off`/`ask`/`auto-read-only` 模式开关属于后续版本；与一次性 Codex 子代理后端（[`subagent-codex`](../subagent/subagent-codex/README.md)）互补而非替代。
