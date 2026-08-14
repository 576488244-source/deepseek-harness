# @deepseek-ai/dsh-codex

[English](README.md) | 中文

Codex 协作 seam 的 Service Definition（`ctx.codex`）：委派词汇、投影运行事件、封闭审批决策集与终止结果。提供方实现本抽象（`@deepseek-ai/dsh-codex-app-server-local`）；消费方拥有会话映射、模型工具与呈现（`@deepseek-ai/dsh-tool-codex`）。

## 类型

| 类型 | 含义 |
|---|---|
| `CodexDelegationRequest` | 一次委派的完整陈述：reason、role（analysis/review/implementation）、writeOwner（deepseek/codex/none）、cwd、scope、expectedOutput、permissionMode（read-only/workspace-write）、externalImpact、prompt |
| `CodexRunEvent` | 投影事件：plan-delta、agent-message-delta、command-delta、command-completed、file-change-completed、token-usage、approval、status、warning |
| `CodexApprovalRequest` / `CodexApprovalDecision` | 服务端发起的审批请求与封闭决策（accept/acceptForSession/decline/cancel） |
| `CodexRunHandle` | 活动运行：threadId、turnId、`events` 异步迭代与 `terminal` 终态 |
| `CodexTerminalResult` | 权威终态：completed/interrupted/failed，含 finalAnswer、tokens、errorMessage |

## 服务

`CodexRuntime` 抽象服务提供 `account()`、`delegate(request, options)`、`interrupt(threadId, turnId?)` 与 `status()`。实现必须保证：委派前校验服务端事实；`terminal` 以协议终态为准；审批缺省 fail closed；dispose 终止子进程。

## 已知限制与暂缓事项

- 首版无 UI 投影与持久会话事件：协作视图与跨重启线程恢复属于后续 UI 版本。
- `off` 协作模式是隐式的（不挂载 `tool-codex` 即无委派工具）；显式 off/ask/auto-read-only 开关暂缓。
