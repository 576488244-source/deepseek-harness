# @deepseek-ai/dsh-codex-app-server-local

[English](README.md) | 中文

Codex 协作 seam 的本机提供方：惰性启动的 `codex app-server --stdio` 子进程，`initialize`→`initialized`→`account/read` 握手，线程启动/恢复与轮次生命周期，投影事件，Harness 路由的审批决策，以及整棵进程树清理。

## 配置

```yaml
- id: codex-app-server-local
  name: '@deepseek-ai/dsh-codex-app-server-local'
  config:
    # 必填：本部署验证过的 codex 可执行文件绝对路径（绝不用 PATH 猜测）
    codexBin: 'C:\\Users\\<you>\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'
    env: {}
    requestTimeoutMs: 30000
    disposeGraceMs: 3000
```

| 配置键 | 默认值 | 含义 |
|---|---|---|
| `codexBin` | 无（必填） | 绝对路径；加载时校验，非绝对路径直接失败 |
| `env` | `{}` | 显式子进程环境，叠加在 subprocess seam 清洗后的父环境之上 |
| `requestTimeoutMs` | 未设 | 单次 JSON-RPC 请求超时（毫秒，正数） |
| `disposeGraceMs` | 未设 | 进程树逐级终止宽限期（毫秒，正数） |
| `model` | 未设 | 部署钉死的模型覆盖，应用于每个轮次 |

## 行为

- 首次 `account()`/`delegate()` 时 spawn 子进程；握手失败即终止并报错，不循环重启。
- 首版请求白名单：`initialize`、`account/read`、`account/rateLimits/read`、`model/list`、`configRequirements/read`、`skills/list`、`thread/start`、`thread/resume`、`thread/read`、`thread/list`、`thread/unsubscribe`、`turn/start`、`turn/steer`、`turn/interrupt`、`review/start`。白名单外方法在本地拒绝，不会上协议线。
- 每次委派固定 `approvalPolicy: on-request` 与声明的 read-only/workspace-write 沙箱；`danger-full-access` 与 `never` 不可用。
- 服务端发起的审批请求（command/fileChange/permissions）经运行级 handler 应答，决策随原始 JSON-RPC id 返回；无 handler 时一律 `decline`（fail closed）。
- `turn/start` 响应到达前的通知按线程缓冲并在运行建立后重放，乱序帧不丢失。
- App Server 异常退出使全部活动运行以 `failed` 结算，绝不自动重放。dispose 中断活动轮次、关闭传输并等待整棵进程树退出。

## 已知限制与暂缓事项

- 账户状态变化（`account/updated`、`account/rateLimits/updated`）不刷新缓存摘要；摘要只在握手时读取。
- `codex_status` 的限流百分比为 null 直到后续版本消费 `account/rateLimits/read`。
- 协议证据锁定 codex-cli 0.147.0（生成产物位于 `tests/fixtures/protocol/`）；升级 Codex 需重新生成并核对。
