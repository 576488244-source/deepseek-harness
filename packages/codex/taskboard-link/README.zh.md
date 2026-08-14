# @deepseek-ai/dsh-taskboard-link

[English](README.md) | 中文

把 Codex 协作会话绑定到 dashi-taskboard 执行方案的 host 插件：通过 taskboard **已批准的 loopback 本地 API**（`/api/local/execution-plans`）创建并绑定方案草稿，并把协作摘要作为任务评论回写。绝不直接写 taskboard 的 SQLite，绝不启动 taskboard 侧的 Codex 线程（确认与验收始终是 taskboard 侧的人工动作）。

## 配置

```yaml
- id: taskboard-link
  name: '@deepseek-ai/dsh-taskboard-link'
  config:
    baseUrl: 'http://127.0.0.1:47823'
    requestTimeoutMs: 10000
    actorName: 'DeepSeek Harness'
```

| 配置键 | 默认值 | 含义 |
|---|---|---|
| `baseUrl` | `http://127.0.0.1:47823` | taskboard 本地 API 根地址 |
| `requestTimeoutMs` | 10000 | 单请求超时（毫秒，正数） |
| `actorName` | `DeepSeek Harness` | 写入评论时的署名 |

## 命令

- `/codex-task link <taskId>`：调用 `POST /api/local/execution-plans` 创建方案草稿，把 `taskId + planId + updatedAt` 以 `codex/taskboard` 会话事件持久绑定（可重建）。
- `/codex-task status`：读取绑定方案的当前状态与风险级别。
- `/codex-task report`：把本会话最近一次 `codex_delegate`/`codex_continue` 的结果摘要作为任务评论回写（taskboard 只接收最终摘要）。

本插件可选挂载：不挂载时 Harness 与 taskboard 各自独立运行，互不影响。

## 已知限制与暂缓事项

- 不触发方案确认（`confirm`）与验收（`accept`）：两者保持 taskboard 侧的人工动作，避免 Harness 意外启动付费执行线程。
- 多代理运行的持久化（`agent_runs`）未引入：会话内只保存单个 `codex/taskboard` 绑定，不把多个 id 拼入单字段。
- 回写走评论 API；未使用 taskboard 的 `ai_chat_threads`/`codex_conversation_index` 生命周期。
