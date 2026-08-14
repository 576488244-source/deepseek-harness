# Agent Note: Codex 协作 seam

Status: implemented

## Problem

把一项自包含任务委派给 Codex 并收集一份最终回答，已由一次性 [Codex subagent 后端](2026-08-04-claude-code-and-codex-subagent-backends.md)覆盖。DeepSeek 与 Codex 之间的协作需要更多：持久线程、流式的计划/消息/命令/文件变化、经由 Harness 审批通道路由的审批决策、中断，以及会话到线程的绑定，让后续轮次能继续同一条线程。subagent 提供方刻意不拥有以上任何一项——它的线程是临时的，它的审批是无人值守的拒绝，它的结果只是一份最终回答。

## Decision

harness 以 `packages/codex/` 下三个包交付一条新的 `ctx.codex` 能力 seam：

- **`@deepseek-ai/dsh-codex`**（Service Definition）——委派词汇（`CodexDelegationRequest`，含 reason/role/writeOwner/cwd/scope/expectedOutput/permissionMode/externalImpact）、投影运行事件（`plan-delta`、`agent-message-delta`、`command-delta`、`command-completed`、`file-change-completed`、`token-usage`、`approval`、`status`、`warning`）、封闭的审批决策集（`accept`/`acceptForSession`/`decline`/`cancel`）以及终止结果（`completed`/`interrupted`/`failed`，带 `finalAnswer` 与 `tokens`）。
- **`@deepseek-ai/dsh-codex-app-server-local`**（Service Provider）——通过 `ctx.subprocess` 惰性启动的 `codex app-server --stdio` 子进程，`initialize`→`initialized`→`account/read` 握手，首版请求白名单，线程启动/恢复与轮次生命周期，乱序通知缓冲，按运行路由并以原始 JSON-RPC id 应答的审批，整棵进程树清理，以及崩溃结算（活动运行失败，绝不自动重放）。
- **`@deepseek-ai/dsh-tool-codex`**（Consumer）——四个模型工具 `codex_delegate` / `codex_continue` / `codex_interrupt` / `codex_status`。消费方在调用提供方之前重建服务端事实：cwd 默认取会话工作区，写所有权对任何非 codex 写入者以及 analysis/review 角色强制 `read-only`，每个 scope 条目都是绝对路径。服务端发起的审批经共享的 `ctx.approval` 通道路由；除 `allowed-once` 之外的一切都回答 `decline`（fail closed）。

会话到线程的绑定在消费方中为进程内状态：线程 id 对模型可见地出现在每次工具结果里，因此可从会话日志重放，但跨 Harness 重启恢复绑定推迟到协作 UI 版本。

协议面由 `packages/codex/codex-app-server-local/tests/fixtures/protocol/` 中的生成产物固定（`codex app-server generate-ts` / `generate-json-schema` 生成的 TS 类型与 JSON Schema，codex-cli 0.147.0）。提供方代码只消费这些产物声明的字段。传输层复用 `@deepseek-ai/dsh-sdk-protocol` 的 `JsonRpcLineTransport`，与 subagent 后端相同的帧层。

## Alternatives considered

**把 `@deepseek-ai/dsh-subagent-codex` 扩展成协作面。** subagent seam 的约定是一项自包含任务进、一份最终回答出，附带无人值守审批；持久线程、流式事件与用户审批是另一个产品面。扩展 subagent 提供方会把这个面拖进其消费方从未要求的约定里。

**复用 MCP 桥（`@deepseek-ai/dsh-mcp-client`）作为产品路径。** Phase 2 冒烟运行证明模型能通过 MCP 调用 `codex`，但桥的渲染投影丢弃了 `structuredContent.threadId`，后续轮次若不靠模型手传 id 就无法继续同一条线程——而且桥不暴露审批路由或中断通道。MCP 仅保留为快速验证与回退路径。

**让模型在两次调用之间自行传递线程 id（无绑定）。** 与 MCP 路径失败同理否决：id 必须是 harness 拥有的事实，而不是模型的自觉。

## Consequences

- taskboard 关联以可选 host 插件 `@deepseek-ai/dsh-taskboard-link` 交付：`/codex-task link <taskId>` 经 taskboard 已批准的 loopback API 创建方案草稿并以持久 `codex/taskboard` 会话事件绑定 `taskId + executionPlanId`；`/codex-task status` 读取方案；`/codex-task report` 把最近委派摘要作为任务评论回写。插件绝不直接写 taskboard 的 SQLite、绝不确认方案、绝不启动 taskboard 侧 Codex 线程——确认与验收始终是 taskboard 侧人工动作，卸载插件后两系统完全独立。
- 协作模式是持久的会话级事实：`/codex-mode off|ask|auto-read-only` 追加 `codex/mode` 会话事件（last-write-wins），部署配置钉住默认值（`ask`），消费方在每次委派前折叠生效模式。`off` 在任何提供方调用前拒绝；`ask` 对每次委派经 `ctx.approval` 确认并附额度提示；`auto-read-only` 放行只读委派而无需确认，写入仍需显式批准。会话级轮次与 Token 预算（配置 `maxTurnsPerSession`/`maxTokensPerSession`）在预算边缘拒绝委派，模型提示词章节陈述委派策略（仅独立复核、复杂分析、方案校验或用户明确要求）。
- 单写者控制基于三项服务端事实，绝不依赖模型自觉：提供方拒绝任何非 codex 写入者以及 analysis/review 角色的 `workspace-write`；工具执行是串行的，因此 `codex_delegate` 调用在途时 DeepSeek 无法写入；Codex 轮次内的每次写/命令/联网动作都由审批决策把关。显式的跨 worktree 写租约注册表推迟到并行写版本。
- 首版交付 `conversation.view` 标签页（`@deepseek-ai/dsh-client-ui-codex`，slot id `codex-collaboration`）作为实时协同面板。其实时通道是 `codex` 会话投影：消费方注册投影单元（`key: 'codex'`、`stateVersion: 1`、最新在前、按线程 last-write-wins），并在运行期间追加节流 `codex/run` 快照（每运行每秒至多一条）加必定追加的权威终态快照；运行卡显示角色/写入者/权限模式/工作目录、累计计划与消息文本、已完成命令及退出码、文件变化数、Token 用量、脱敏连接信息与最终答案或错误。投影值缺失的会话回退到从已记录工具调用与结果重建的委派账本——天然刷新安全。实时动作（中断/继续/状态）保持模型工具语义，沿用 ui-jobs 只读列表先例；用于实时状态的 Host Remote 与中断按钮暂缓。
- 首版审批呈现经共享 `ctx.approval` 通道路由：`tool-codex` 对每个服务端发起的请求都用 `approval.request` 应答，因此现有 ApprovalPanel 会以投影细节（命令文本、网络 host/protocol）渲染命令/文件/权限问题。专用分类卡片暂缓。
- 当消费方无法触达 `ctx.approval`（无 agent、无应答者、或非允许结果）时，审批拒绝是 fail-closed 的回答；一个无人能答的审批绝不会变成执行。
- 提供方绝不提供 `danger-full-access` 或 `approvalPolicy: never`；每次委派都固定为 `on-request` 与所声明的 read-only/workspace-write 沙箱。
- 覆盖率：新包尚未满足逐文件 100% 覆盖门槛；现有套件已固定行为（握手、白名单、缓冲、审批、中断、崩溃、清理、通过真实启动的 fake app-server 的 loader 组合、运行快照折叠与模式折叠、快照追加与投影单元驱动、视图实时运行卡与记录推导回退、浏览器插件注册与清理、模式/预算门、以及基于 fake API 的 taskboard 关联/状态/回写命令），覆盖率补齐由 CI 跟踪。
