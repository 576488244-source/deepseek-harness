/**
 * Codex collaboration view model: derive the per-session delegation records
 * from the chat projection's tool-call blocks. Pure functions over the
 * snapshot — refresh-safe by construction, because every displayed fact is
 * the session log's own tool/call and tool/result material.
 */
import type { ToolCallBlock, ToolResultNode } from '@deepseek-ai/dsh-client-runtime/client'

const DELEGATION_TOOLS: ReadonlySet<string> = new Set([
  'codex_delegate',
  'codex_continue',
  'codex_interrupt',
  'codex_status',
])

/** The tool names this view presents. */
export type CodexToolName = 'codex_delegate' | 'codex_continue' | 'codex_interrupt' | 'codex_status'

/** One presented delegation record, derived from a settled or running tool call. */
export interface CodexRecord {
  readonly callId: string
  readonly name: CodexToolName
  /** Unix epoch ms of the anchoring call. */
  readonly time: number
  readonly turn: number
  readonly status: 'running' | 'completed' | 'failed'
  readonly args: {
    readonly reason?: string
    readonly role?: string
    readonly writeOwner?: string
    readonly permissionMode?: string
    readonly externalImpact?: string
    readonly cwd?: string
    readonly expectedOutput?: string
    readonly prompt?: string
    readonly threadId?: string
  }
  /** Extracted bound thread id from the result text, when the provider reported one. */
  readonly resultThreadId?: string
  /** Settled result text (or the interrupt/status answer). */
  readonly resultText?: string
}

const THREAD_ID_PATTERN = /thread ([A-Za-z0-9-]{8,})/

function parseArgs(raw: string): CodexRecord['args'] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (_malformedArgs) {
    return {}
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const record = parsed as Record<string, unknown>
  const args: Record<string, string> = {}
  const pick = (key: string, target: string): void => {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) args[target] = value
  }
  pick('reason', 'reason')
  pick('role', 'role')
  pick('write_owner', 'writeOwner')
  pick('permission_mode', 'permissionMode')
  pick('external_impact', 'externalImpact')
  pick('cwd', 'cwd')
  pick('expected_output', 'expectedOutput')
  pick('prompt', 'prompt')
  pick('thread_id', 'threadId')
  return args
}

function resultText(block: ToolResultNode): string {
  let text = ''
  for (const item of block.content) {
    if (item.type === 'text') text += item.text
  }
  return text
}

/**
 * Derive this session's Codex delegation records from the chat projection's
 * tool-call blocks. Running calls render as in-flight records; settled calls
 * carry their result text and extracted thread id.
 * @param blocks - the chat snapshot's tool-call blocks, in presentation order.
 * @returns the presented records, oldest first.
 */
export function deriveCodexRecords(blocks: readonly ToolCallBlock[]): readonly CodexRecord[] {
  const records: CodexRecord[] = []
  for (const block of blocks) {
    // The in-window call head of a settled block, or the running block itself
    // (which always carries its head). A settled block whose tool/call fell
    // outside the window has a null head and contributes nothing.
    const head = 'kind' in block ? block.call : block
    if (head === null) continue
    if (!DELEGATION_TOOLS.has(head.name)) continue
    const args = parseArgs(head.argsRaw)
    if ('kind' in block) {
      const text = resultText(block)
      const match = THREAD_ID_PATTERN.exec(text)
      records.push({
        callId: block.callId,
        name: head.name as CodexToolName,
        time: block.callTime ?? block.time,
        turn: 0,
        status: block.isError ? 'failed' : 'completed',
        args,
        ...match?.[1] === undefined ? {} : { resultThreadId: match[1] },
        ...text.length === 0 ? {} : { resultText: text },
      })
      continue
    }
    records.push({
      callId: block.callId,
      name: head.name as CodexToolName,
      time: block.time,
      turn: block.turn,
      status: 'running',
      args,
    })
  }
  return records
}
