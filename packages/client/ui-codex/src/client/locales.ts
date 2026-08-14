/** Dictionary namespace for the Codex collaboration view. */

export const NS = 'codex'

export type CodexKey =
  | 'view.codex'
  | 'header.mode'
  | 'header.modeAsk'
  | 'header.quotaNote'
  | 'header.connectionHint'
  | 'empty'
  | 'record.running'
  | 'record.completed'
  | 'record.failed'
  | 'field.reason'
  | 'field.role'
  | 'field.writeOwner'
  | 'field.cwd'
  | 'field.expectedOutput'
  | 'field.externalImpact'
  | 'field.permissionMode'
  | 'field.thread'
  | 'field.prompt'
  | 'field.result'
  | 'action.interruptHint'
  | 'action.continueHint'
  | 'role.analysis'
  | 'role.review'
  | 'role.implementation'
  | 'owner.deepseek'
  | 'owner.codex'
  | 'owner.none'
  | 'status.interrupt'

export const zh: Record<CodexKey, string> = {
  'view.codex': 'Codex 协作',
  'header.mode': '协作模式',
  'header.modeAsk': 'ask（默认）：委派需经确认',
  'header.quotaNote': '每次真实 Codex 轮次消耗当前 ChatGPT/Codex 账户额度。',
  'header.connectionHint': '连接状态与账户信息请让 DeepSeek 使用 codex_status 工具查询。',
  empty: '本会话还没有 Codex 委派记录。',
  'record.running': '执行中',
  'record.completed': '已完成',
  'record.failed': '已失败',
  'field.reason': '委派原因',
  'field.role': '角色',
  'field.writeOwner': '写入者',
  'field.cwd': '工作目录',
  'field.expectedOutput': '期望交付物',
  'field.externalImpact': '外部影响',
  'field.permissionMode': '权限模式',
  'field.thread': '线程',
  'field.prompt': '任务',
  'field.result': '结果',
  'action.interruptHint': '停止：让 DeepSeek 调用 codex_interrupt。',
  'action.continueHint': '继续：让 DeepSeek 调用 codex_continue 复用绑定线程。',
  'role.analysis': '分析',
  'role.review': '复核',
  'role.implementation': '实施',
  'owner.deepseek': 'DeepSeek',
  'owner.codex': 'Codex',
  'owner.none': '无',
  'status.interrupt': '中断',
}

export const en: Record<CodexKey, string> = {
  'view.codex': 'Codex Collaboration',
  'header.mode': 'Mode',
  'header.modeAsk': 'ask (default): delegation requires confirmation',
  'header.quotaNote': 'Each real Codex turn consumes ChatGPT/Codex account quota.',
  'header.connectionHint': 'Ask DeepSeek to run codex_status for connection and account facts.',
  empty: 'No Codex delegation in this session yet.',
  'record.running': 'Running',
  'record.completed': 'Completed',
  'record.failed': 'Failed',
  'field.reason': 'Reason',
  'field.role': 'Role',
  'field.writeOwner': 'Write owner',
  'field.cwd': 'Working directory',
  'field.expectedOutput': 'Expected output',
  'field.externalImpact': 'External impact',
  'field.permissionMode': 'Permission mode',
  'field.thread': 'Thread',
  'field.prompt': 'Task',
  'field.result': 'Result',
  'action.interruptHint': 'Stop: ask DeepSeek to call codex_interrupt.',
  'action.continueHint': 'Continue: ask DeepSeek to call codex_continue on the bound thread.',
  'role.analysis': 'Analysis',
  'role.review': 'Review',
  'role.implementation': 'Implementation',
  'owner.deepseek': 'DeepSeek',
  'owner.codex': 'Codex',
  'owner.none': 'None',
  'status.interrupt': 'Interrupt',
}
