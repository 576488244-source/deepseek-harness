# @deepseek-ai/dsh-tool-codex

[English](README.md) | 中文

`ctx.codex` 协作 seam 的模型工具消费方：`codex_delegate` / `codex_continue` / `codex_interrupt` / `codex_status` 加 `/codex-mode` 会话模式命令。消费方在调用提供方之前重建服务端事实，并把服务端发起的审批经共享 `ctx.approval` 通道路由。

## 配置

| 配置键 | 默认值 | 含义 |
|---|---|---|
| `maxEventTextChars` | 32000 | 每次委派收集进模型可见结果的事件文本字符上限 |
| `mode` | `ask` | 部署默认协作模式；会话 `/codex-mode` 覆盖之 |
| `maxTurnsPerSession` | 8 | 每会话 Codex 轮次预算，超出拒绝委派 |
| `maxTokensPerSession` | 200000 | 每会话累计 Codex Token 预算，超出拒绝委派 |

## 会话模式

`/codex-mode [off|ask|auto-read-only]` 追加持久 `codex/mode` 会话事件（last-write-wins）。`off` 拒绝一切委派且不消耗额度；`ask`（默认）对每次委派经审批面板确认并附额度提示；`auto-read-only` 放行只读委派，任何写入、命令或联网动作仍需显式批准。模式事实可从会话日志重建。

## 会话投影

- 消费者向会话投影注册表注册 `codex` 投影单元（`key: 'codex'`、`stateVersion: 1`）：状态为最新在前的 `CodexRunSnapshot` 列表，按线程 id last-write-wins，由日志尾部播种并随实时事件驱动。浏览器端 Codex 协作视图（ui-codex）渲染该投影。
- 运行期间消费者追加节流 `codex/run` 快照——每个运行每秒至多一条——使视图实时跟踪运行；终态快照（completed / failed / interrupted，含最终答案或错误与 token 数）为权威状态且必定追加。
- 快照携带运行开始时捕获的脱敏连接信息；快照内每条命令输出截断为 2000 字符。快照是会话日志记录，从不进入模型请求，因此对模型 token 与 KV 缓存零影响。

## 模型体验

### codex_delegate

#### 模型看到的内容

工具描述声明：write_owner 必须是 `codex` 才允许 workspace-write；analysis/review 角色始终只读；cwd 默认会话工作区；返回的线程 id 绑定到本会话供 `codex_continue` 使用；Codex 轮次内的命令、文件变化与联网必须经用户审批，未获批准即停止。系统提示章节附加委派策略：仅独立复核、复杂代码分析、方案校验或用户明确要求时委派。

#### Token 影响

结果包含事件流文本（计划、消息增量、命令与文件变化）与最终回答，受 `maxEventTextChars` 上限约束；绑定信息（线程 id）随结果持久进入会话日志。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后。

### codex_continue / codex_interrupt / codex_status

`codex_continue` 复用绑定线程与上次委派的角色、写所有权和权限模式；`codex_interrupt` 幂等停止绑定线程的活动轮次；`codex_status` 返回脱敏的连接、账户、限流与绑定线程状态。

## 已知限制与暂缓事项

- 会话绑定与预算计数为进程内状态：Harness 重启后丢失（线程 id 仍在会话日志中，可由模型显式传入恢复）。
- 显式跨 worktree 写租约注册表暂缓；单写者由串行工具执行、Provider 的 write-owner 强制与审批门共同保证。
- `auto-read-only` 的会话开关目前只有 `/codex-mode` 命令入口；设置 UI 暂缓。
