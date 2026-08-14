/**
 * One live delegation run: the projected event queue and the terminal
 * settlement for a single Codex thread/turn. Notification dispatch projects
 * the consumed wire subset into {@link CodexRunEvent}; everything else is
 * dropped here (never surfaced to the model or UI).
 * @module @deepseek-ai/dsh-codex-app-server-local/run
 */

import type {
  CodexRunEvent,
  CodexRunHandle,
  CodexTerminalResult,
  CodexThreadId,
  CodexTurnId,
} from '@deepseek-ai/dsh-codex'
import type { CodexAppServerConnection } from './wire.ts'

type JsonObject = Record<string, unknown>

/** Terminal statuses this provider accepts from the wire turn payload. */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'interrupted', 'failed'])

/** Bounded push queue behind one run's `events` iterable. */
export class RunEventQueue implements AsyncIterable<CodexRunEvent> {
  private readonly items: CodexRunEvent[] = []
  private readonly waiters: Array<{
    readonly resolve: (result: IteratorResult<CodexRunEvent>) => void
    readonly reject: (error: Error) => void
  }> = []
  private ended: IteratorResult<CodexRunEvent> | undefined

  /** Append one event; a no-op once the queue has ended. */
  push(event: CodexRunEvent): void {
    if (this.ended !== undefined) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) {
      waiter.resolve({ done: false, value: event })
      return
    }
    this.items.push(event)
  }

  /** End the queue, flushing any pending waiter with the terminal result. */
  end(): void {
    if (this.ended !== undefined) return
    this.ended = { done: true, value: undefined }
    for (const waiter of this.waiters) waiter.resolve(this.ended)
    this.waiters.length = 0
  }

  [Symbol.asyncIterator](): AsyncIterator<CodexRunEvent> {
    return {
      // Arrow body keeps `this` as the queue instance without an alias.
      next: (): Promise<IteratorResult<CodexRunEvent>> => {
        // Buffered events drain first, even after the queue has ended: the
        // terminal settlement flushes pending consumers but must not drop
        // events that were pushed before it.
        const item = this.items.shift()
        if (item !== undefined) return Promise.resolve({ done: false, value: item })
        if (this.ended !== undefined) return Promise.resolve(this.ended)
        return new Promise<IteratorResult<CodexRunEvent>>((resolve, reject) => {
          this.waiters.push({ resolve, reject })
        })
      },
    }
  }
}

function object(value: unknown, label: string): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`codex-app-server-local: app-server returned invalid ${label}`)
  }
  return value as JsonObject
}

/**
 * One live run: event projection, terminal settlement, and remote
 * interruption for one thread/turn pair. Settling is idempotent — the first
 * authoritative terminal fact wins.
 */
export class CodexRun implements CodexRunHandle {
  readonly events: RunEventQueue = new RunEventQueue()
  private settled = false
  private lastFinalAnswer: string | undefined
  private lastUnphasedAnswer: string | undefined
  private inputTokens = 0
  private outputTokens = 0
  private readonly terminalResolvers = Promise.withResolvers<CodexTerminalResult>()

  constructor(
    readonly threadId: CodexThreadId,
    readonly turnId: CodexTurnId,
    private readonly connection: CodexAppServerConnection,
  ) {}

  get terminal(): Promise<CodexTerminalResult> {
    return this.terminalResolvers.promise
  }

  /** Ask the app-server to interrupt the active turn. Idempotent. */
  interrupt(): void {
    this.connection.interrupt(this.threadId, this.turnId)
  }

  /** Settle the run with a terminal result; later calls are ignored. */
  settle(result: CodexTerminalResult): void {
    if (this.settled) return
    this.settled = true
    this.events.end()
    this.terminalResolvers.resolve(result)
  }

  /**
   * Project one wire notification. Returns without effect for notifications
   * outside the consumed subset or belonging to other runs.
   * @param method - the wire notification method.
   * @param params - the wire params.
   */
  dispatch(method: string, params: JsonObject): void {
    if (this.settled) return
    switch (method) {
      case 'item/agentMessage/delta':
        this.pushDelta(params, 'agent-message-delta')
        return
      case 'item/plan/delta':
        this.pushDelta(params, 'plan-delta')
        return
      case 'item/commandExecution/outputDelta':
        this.pushCommandDelta(params)
        return
      case 'item/completed':
        this.projectCompletedItem(params)
        return
      case 'thread/tokenUsage/updated':
        this.projectTokenUsage(params)
        return
      case 'thread/status/changed':
        this.events.push({ kind: 'status', status: describeThreadStatus(params) })
        return
      case 'error':
      case 'warning':
      case 'configWarning':
        this.projectWarning(params)
        return
      case 'thread/closed':
        // The server closed the thread without a terminal turn fact; the run
        // cannot continue and must not be replayed.
        this.settle({ status: 'interrupted' })
        return
      default:
        return
    }
  }

  private pushDelta(params: JsonObject, kind: 'agent-message-delta' | 'plan-delta'): void {
    const delta = params.delta
    if (typeof delta !== 'string' || delta.length === 0) return
    this.events.push({ kind, text: delta })
  }

  private pushCommandDelta(params: JsonObject): void {
    const delta = params.delta
    if (typeof delta !== 'string' || delta.length === 0) return
    this.events.push({ kind: 'command-delta', text: delta })
  }

  private projectCompletedItem(params: JsonObject): void {
    const item = object(params.item, 'item/completed item')
    switch (item.type) {
      case 'agentMessage': {
        const text = typeof item.text === 'string' ? item.text : undefined
        if (text === undefined || text.length === 0) return
        if (item.phase === 'final_answer') this.lastFinalAnswer = text
        else if (item.phase === null || item.phase === undefined) this.lastUnphasedAnswer = text
        return
      }
      case 'commandExecution': {
        const command = typeof item.command === 'string' ? item.command : ''
        const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : ''
        const exitCode = typeof item.exitCode === 'number' ? item.exitCode : null
        this.events.push({ kind: 'command-completed', command, exitCode, output })
        return
      }
      case 'fileChange': {
        const changes = Array.isArray(item.changes) ? item.changes.length : 0
        this.events.push({ kind: 'file-change-completed', summary: `${changes} file change${changes === 1 ? '' : 's'} applied` })
        return
      }
      default:
        return
    }
  }

  private projectTokenUsage(params: JsonObject): void {
    const usage = object(params.tokenUsage, 'thread/tokenUsage/updated tokenUsage')
    const last = usage.last === null || usage.last === undefined ? undefined : object(usage.last, 'tokenUsage last')
    if (last === undefined) return
    if (typeof last.inputTokens === 'number') this.inputTokens = Math.max(this.inputTokens, last.inputTokens)
    if (typeof last.outputTokens === 'number') this.outputTokens = Math.max(this.outputTokens, last.outputTokens)
    this.events.push({ kind: 'token-usage', inputTokens: this.inputTokens, outputTokens: this.outputTokens })
  }

  private projectWarning(params: JsonObject): void {
    const method = params.method
    const message = typeof params.message === 'string' && params.message.length > 0
      ? params.message
      : `app-server ${typeof method === 'string' ? method : 'diagnostic'}`
    this.events.push({ kind: 'warning', message })
  }

  /**
   * Build the authoritative terminal result from the wire turn payload.
   * @param turn - the `turn/completed` turn object.
   * @returns the terminal result.
   */
  terminalFrom(turn: JsonObject): CodexTerminalResult {
    const status = turn.status
    if (typeof status !== 'string' || !TERMINAL_STATUSES.has(status)) {
      throw new Error(`codex-app-server-local: app-server returned invalid terminal turn status ${JSON.stringify(status)}`)
    }
    const error = turn.error === null || turn.error === undefined ? undefined : object(turn.error, 'turn error')
    const finalAnswer = this.lastFinalAnswer ?? this.lastUnphasedAnswer
    const tokens = this.inputTokens > 0 || this.outputTokens > 0
      ? { input: this.inputTokens, output: this.outputTokens }
      : undefined
    const terminalStatus = status as CodexTerminalResult['status']
    if (terminalStatus === 'completed') {
      return {
        status: terminalStatus,
        ...finalAnswer !== undefined && finalAnswer.trim().length > 0 ? { finalAnswer } : {},
        ...tokens === undefined ? {} : { tokens },
      }
    }
    return {
      status: terminalStatus,
      ...error !== undefined && typeof error.message === 'string' ? { errorMessage: error.message } : {},
      ...error !== undefined && typeof error.codexErrorInfo === 'string' ? { codexErrorInfo: error.codexErrorInfo } : {},
      ...tokens === undefined ? {} : { tokens },
    }
  }
}

/** Render a thread/status/changed payload as one status line. */
function describeThreadStatus(params: JsonObject): string {
  const status = params.status
  if (status !== null && typeof status === 'object') {
    const type = (status as JsonObject).type
    if (typeof type === 'string') return `thread ${type}`
  }
  if (typeof status === 'string') return `thread ${status}`
  return 'thread status changed'
}
