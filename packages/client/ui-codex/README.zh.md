# @deepseek-ai/dsh-client-ui-codex

[English](README.md) | 中文

Codex 协作面，浏览器半：会话视图环里的一个标签页（`conversation.view` 注册 id `codex-collaboration`），实时渲染本会话的 Codex 运行状态——数据来自 `codex` 会话投影；投影缺失的旧会话回退到已记录的 `tool/call` / `tool/result` 委派账本。

## 行为

- 实时通道是 `codex` 会话投影，由 `tool-codex` 消费者在运行期间追加的节流 `codex/run` 快照驱动。每张运行卡显示线程 id、角色、写入者、权限模式、外部影响、工作目录、任务文本、累计计划/消息文本、已完成命令及退出码、文件变化数、token 用量、脱敏连接信息与最终答案或错误；进行中快照显示为执行中，终态快照（completed / failed / interrupted）为权威状态。
- 投影值缺失的会话，视图从 `tool/call` / `tool/result` 事件重建委派账本：`codex_delegate` / `codex_continue` / `codex_interrupt` / `codex_status` 的全部调用，含委派原因、角色、写入者、权限模式、外部影响、工作目录、期望交付物、任务文本、线程 id 与结果文本。
- 顶部横幅固定显示协作模式（ask 默认）与额度提示；连接查询与实时停止/继续保持模型工具语义（`codex_status` / `codex_interrupt` / `codex_continue`），本视图不发起任何 Host RPC。
- 所有展示事实都来自会话日志（`codex/run` 事件或工具事件），因此页面刷新或切换标签页后完整恢复。

## 模型体验

### 实时运行面板

#### 模型看到什么

无直接影响：本视图只渲染已记录的会话事件，不新增任何模型可见输入或提示词段落。

#### Token 影响

无；视图从不进入模型请求。它所消费的宿主侧 `codex/run` 快照每个运行每节流秒追加一条日志事件，外加一条终态快照。

#### KV 缓存影响

无。

## 已知限制与暂缓事项

- 无 Host RPC：连接状态、限流百分比与中断按钮不在本视图内（模型工具可用）。
- 显式 `off`/`ask`/`auto-read-only` 开关尚未有 UI；横幅固定显示 ask 默认文案。
- 快照中每条命令的输出被截断为 2000 字符（`tool-codex` 消费者侧边界），卡片内容不细化到 1 秒快照节流以下。
