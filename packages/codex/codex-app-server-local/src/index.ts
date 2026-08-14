/**
 * Local Service Provider for the codex collaboration seam: one lazily spawned
 * `codex app-server` child over stdio, the initialize/initialized handshake,
 * thread/turn lifecycle with projected events, Harness-routed approval
 * decisions, and whole-tree teardown on disposal. App-server crashes settle
 * every active run `failed` — this provider never auto-replays.
 * @module @deepseek-ai/dsh-codex-app-server-local
 */

import { isAbsolute } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type {
  CodexAccountSummary,
  CodexApprovalDecision,
  CodexApprovalRequest,
  CodexDelegateOptions,
  CodexDelegationRequest,
  CodexRunHandle,
  CodexTerminalResult,
  CodexThreadId,
  CodexTurnId,
} from '@deepseek-ai/dsh-codex'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { CodexAppServerConnection } from './wire.ts'
import type { WireNotificationHandler } from './wire.ts'
import { CodexRun } from './run.ts'

export const name = 'codex-app-server-local'
export const inject = ['subprocess']

/**
 * Configuration for the local app-server provider. The Codex executable must
 * be the absolute path this deployment verified (never a PATH guess), and the
 * optional model override is a deployment choice, not a per-call default.
 * `args` replaces the fixed `['app-server']` argv tail for deployments whose
 * entry is a runtime plus a script (Windows node.exe + codex.js).
 */
export interface Config {
  /** Absolute path of the verified `codex` executable (spawned with `app-server`). */
  codexBin: string
  /** Argv tail after codexBin; defaults to `['app-server']`. */
  args?: string[]
  /** Explicit environment entries layered after the subprocess seam's scrub. */
  env?: Record<string, string>
  /** Per-request timeout for app-server JSON-RPC requests. */
  requestTimeoutMs?: number
  /** Grace between process-tree termination tiers during teardown. */
  disposeGraceMs?: number
  /** Model override applied to every turn, when the deployment pins one. */
  model?: string
}

/** Runtime configuration schema for the local app-server provider. */
export const Config: z<Config> = z.object({
  codexBin: z.string().required(),
  args: z.array(z.string()),
  env: z.dict(z.string()),
  requestTimeoutMs: z.number(),
  disposeGraceMs: z.number(),
  model: z.string(),
})

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`codex-app-server-local: app-server returned invalid ${label}`)
  }
  return value as Record<string, unknown>
}

/** Validate the server-side facts a delegation request must already carry. */
function validateDelegation(request: CodexDelegationRequest): void {
  if (!isAbsolute(request.cwd)) {
    throw new Error(`codex-app-server-local: delegation cwd must be absolute, got ${JSON.stringify(request.cwd)}`)
  }
  if (request.scope.some(entry => !isAbsolute(entry))) {
    throw new Error('codex-app-server-local: every delegation scope entry must be an absolute path')
  }
  if (request.writeOwner !== 'codex' && request.permissionMode === 'workspace-write') {
    throw new Error('codex-app-server-local: Codex may write only when writeOwner is codex')
  }
  if ((request.role === 'analysis' || request.role === 'review') && request.permissionMode !== 'read-only') {
    throw new Error(`codex-app-server-local: ${request.role} delegations must be read-only`)
  }
}

/** The consumed notification subset, mirrored from the app-server schema. */
const NOTIFICATION_METHODS: ReadonlySet<string> = new Set([
  'thread/started',
  'thread/status/changed',
  'thread/closed',
  'turn/started',
  'turn/completed',
  'turn/plan/updated',
  'turn/diff/updated',
  'item/started',
  'item/completed',
  'item/agentMessage/delta',
  'item/plan/delta',
  'item/commandExecution/outputDelta',
  'serverRequest/resolved',
  'thread/tokenUsage/updated',
  'error',
  'warning',
  'configWarning',
  'account/updated',
  'account/rateLimits/updated',
])

/**
 * Local Codex app-server provider. The child spawns lazily on first use; runs
 * map thread/turn notifications onto live handles; disposal interrupts active
 * turns, closes the transport, and waits for whole-tree exit.
 *
 * Deliberately NOT a `Service` subclass: the plugin form provides it through
 * `ctx.provide('codex', ...)` with parsed config, and a Service constructor
 * would register itself a second time.
 */
export class LocalCodexRuntime {
  private connection: CodexAppServerConnection | undefined
  private child: SubprocessHandle | undefined
  private readonly runs = new Map<string, CodexRun>()
  private accountSummary: CodexAccountSummary | undefined
  private disposed = false
  /**
   * Notifications that arrived after `turn/start` was sent but before its
   * response named the turn. Buffered per thread and replayed once the run
   * exists, so out-of-order frames are never dropped.
   */
  private readonly pendingNotifications = new Map<string, Array<{ method: string; params: Record<string, unknown> }>>()
  /** Test hook: replace the connection factory or the spawn argv. */
  internals: {
    createConnection?: (
      input: Readable,
      output: Writable,
      onNotification: WireNotificationHandler,
      onApproval: (request: CodexApprovalRequest) => Promise<CodexApprovalDecision>,
      onFatal: (error: Error) => void,
    ) => CodexAppServerConnection
    resolveArgv?: (bin: string) => readonly string[]
  } = {}

  constructor(
    ctx: Context,
    private readonly subprocess: SubprocessRuntime,
    private readonly config: Config,
  ) {
    ctx.effect(() => () => this.dispose(), 'codex app-server teardown')
  }

  async account(signal?: AbortSignal): Promise<CodexAccountSummary> {
    await this.ensureConnected(signal)
    return this.accountSummary as CodexAccountSummary
  }

  async delegate(
    request: CodexDelegationRequest,
    options: CodexDelegateOptions = {},
  ): Promise<CodexRunHandle> {
    validateDelegation(request)
    if (this.disposed) throw new Error('codex-app-server-local: provider disposed')
    const connection = await this.ensureConnected(options.signal)
    // One active run per thread: a busy thread cannot start a second turn.
    if (options.threadId !== undefined && this.runs.has(options.threadId)) {
      throw new Error(`codex-app-server-local: thread ${options.threadId} already has an active run`)
    }
    const threadId = options.threadId === undefined
      ? await this.startThread(connection, request, options)
      : await this.resumeThread(connection, options.threadId, request, options)
    return this.startTurn(connection, threadId, request, options)
  }

  interrupt(threadId: CodexThreadId, turnId?: CodexTurnId): Promise<void> {
    const run = this.runs.get(threadId)
    if (run !== undefined) {
      run.interrupt()
      return Promise.resolve()
    }
    // No live run: best-effort remote interrupt when the ids are known.
    const connection = this.connection
    if (connection !== undefined && turnId !== undefined) {
      connection.interrupt(threadId, turnId)
    }
    return Promise.resolve()
  }

  status(): { connected: boolean; activeRuns: number } {
    return { connected: this.connection !== undefined, activeRuns: this.runs.size }
  }

  private async ensureConnected(signal?: AbortSignal): Promise<CodexAppServerConnection> {
    if (this.connection !== undefined) return this.connection
    const bin = await this.subprocess.resolveExecutable(this.config.codexBin, undefined, signal)
    const spec: SubprocessSpawnSpec = {
      argv: this.internals.resolveArgv === undefined
        ? [bin, ...(this.config.args ?? ['app-server'])]
        : [...this.internals.resolveArgv(bin)],
      cwd: process.cwd(),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 8192 } },
      graceMs: this.config.disposeGraceMs ?? 3000,
      ...signal === undefined ? {} : { signal },
      ...this.config.env === undefined ? {} : { env: this.config.env },
    }
    this.child = this.subprocess.spawn(spec)
    const stdout = this.child.stdout
    const stdin = this.child.stdin
    if (stdout === undefined || stdin === undefined) {
      throw new Error('codex-app-server-local: app-server child exposes no piped stdio')
    }
    const connection = this.createConnection(stdout, stdin)
    connection.start()
    try {
      const summary = await connection.initialize(signal ?? neverAborts())
      this.accountSummary = { authType: summary.authType, planType: summary.planType, rateLimitUsedPercent: null }
      this.connection = connection
      // A child crash settles every active run; the provider never replays.
      void this.child.done.then((_outcome) => {
        this.handleChildExit()
      }).catch((_spawnError: unknown) => {
        this.handleChildExit()
      })
      return connection
    } catch (error: unknown) {
      connection.close()
      this.child.terminate()
      throw error
    }
  }

  private createConnection(
    stdout: Readable,
    stdin: Writable,
  ): CodexAppServerConnection {
    if (this.internals.createConnection !== undefined) {
      return this.internals.createConnection(
        stdout,
        stdin,
        (method, params) => { this.dispatchNotification(method, params) },
        request => this.routeApproval(request),
        (error) => { this.handleFatal(error) },
      )
    }
    return new CodexAppServerConnection(stdout, stdin, {
      clientInfo: { name: 'deepseek-harness', title: 'DeepSeek Harness', version: '0.1.0' },
      onNotification: (method, params) => { this.dispatchNotification(method, params) },
      onApproval: request => this.routeApproval(request),
      onFatal: (error) => { this.handleFatal(error) },
    })
  }

  private async startThread(
    connection: CodexAppServerConnection,
    request: CodexDelegationRequest,
    options: CodexDelegateOptions,
  ): Promise<CodexThreadId> {
    const response = object(await connection.request('thread/start', {
      cwd: request.cwd,
      approvalPolicy: 'on-request',
      sandbox: request.permissionMode,
      ...options.model === undefined && this.config.model === undefined ? {} : { model: options.model ?? this.config.model },
    }, options.signal), 'thread/start response')
    const thread = object(response.thread, 'thread/start thread')
    const id = typeof thread.id === 'string' && thread.id.length > 0
      ? thread.id
      : (() => { throw new Error('codex-app-server-local: app-server returned an invalid thread id') })()
    return id as CodexThreadId
  }

  /**
   * Reload a saved thread before its next turn. `thread/resume` rejoins a
   * running thread and loads a stopped one from disk, so both the in-process
   * continuation and the Harness-restart recovery paths use it.
   */
  private async resumeThread(
    connection: CodexAppServerConnection,
    threadId: CodexThreadId,
    request: CodexDelegationRequest,
    options: CodexDelegateOptions,
  ): Promise<CodexThreadId> {
    const response = object(await connection.request('thread/resume', {
      threadId,
      cwd: request.cwd,
      approvalPolicy: 'on-request',
      sandbox: request.permissionMode,
      ...options.model === undefined && this.config.model === undefined ? {} : { model: options.model ?? this.config.model },
    }, options.signal), 'thread/resume response')
    const thread = object(response.thread, 'thread/resume thread')
    const id = typeof thread.id === 'string' && thread.id.length > 0
      ? thread.id
      : (() => { throw new Error('codex-app-server-local: app-server returned an invalid resumed thread id') })()
    if (id !== threadId) {
      throw new Error('codex-app-server-local: app-server resumed a different thread')
    }
    return id as CodexThreadId
  }

  private async startTurn(
    connection: CodexAppServerConnection,
    threadId: CodexThreadId,
    request: CodexDelegationRequest,
    options: CodexDelegateOptions,
  ): Promise<CodexRunHandle> {
    this.pendingNotifications.set(threadId, [])
    const turnResponse = object(await connection.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: request.prompt, text_elements: [] }],
      approvalPolicy: 'on-request',
      sandboxPolicy: request.permissionMode === 'read-only'
        ? { type: 'readOnly', networkAccess: false }
        : {
          type: 'workspaceWrite',
          writableRoots: [request.cwd],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        },
      ...options.model === undefined && this.config.model === undefined ? {} : { model: options.model ?? this.config.model },
    }, options.signal), 'turn/start response')
    const turn = object(turnResponse.turn, 'turn/start turn')
    const turnId = typeof turn.id === 'string' && turn.id.length > 0
      ? turn.id
      : (() => { throw new Error('codex-app-server-local: app-server returned an invalid turn id') })()
    const run = new CodexRun(threadId, turnId as CodexTurnId, connection)
    const approvalHandler = options.approvalHandler
    if (approvalHandler !== undefined) {
      this.runApprovers.set(threadId, {
        threadId,
        turnId: turnId as CodexTurnId,
        handler: approvalHandler,
      })
    }
    this.runs.set(threadId, run)
    // Replay frames the app-server sent before the turn/start response.
    const pending = this.pendingNotifications.get(threadId) ?? []
    this.pendingNotifications.delete(threadId)
    for (const frame of pending) {
      this.dispatchNotification(frame.method, frame.params)
    }
    void run.terminal.then((_result) => {
      this.runs.delete(threadId)
      this.runApprovers.delete(threadId)
    })
    const runSignal = options.signal
    if (runSignal !== undefined) {
      runSignal.addEventListener('abort', () => {
        run.interrupt()
        run.settle({ status: 'interrupted' })
      }, { once: true })
    }
    return run
  }

  /** Approval routing table: the responder of the requesting thread's run. */
  private readonly runApprovers = new Map<string, {
    readonly threadId: CodexThreadId
    readonly turnId: CodexTurnId
    readonly handler: (request: CodexApprovalRequest) => Promise<CodexApprovalDecision>
  }>()

  private routeApproval(request: CodexApprovalRequest): Promise<CodexApprovalDecision> {
    const responder = this.runApprovers.get(request.threadId)
    if (responder === undefined || responder.turnId !== request.turnId) {
      // Fail closed: an approval nobody can answer is a decline, never a pass.
      return Promise.resolve('decline')
    }
    return responder.handler(request)
  }

  private dispatchNotification(method: string, params: Record<string, unknown>): void {
    if (!NOTIFICATION_METHODS.has(method)) return
    const threadId = typeof params.threadId === 'string' ? params.threadId : undefined
    const run = threadId === undefined ? undefined : this.runs.get(threadId)
    if (run !== undefined) {
      this.projectFrame(method, params, run)
      return
    }
    // The turn/start response has not arrived yet: buffer for the replay.
    if (threadId !== undefined && this.pendingNotifications.has(threadId)) {
      this.pendingNotifications.get(threadId)?.push({ method, params })
    }
  }

  /**
   * Project one consumed frame onto its run: the terminal fact goes through
   * the turn validator; everything else is the run's own projection.
   */
  private projectFrame(method: string, params: Record<string, unknown>, run: CodexRun): void {
    if (method === 'turn/completed') {
      this.handleTurnCompleted(params)
      return
    }
    run.dispatch(method, params)
  }

  private handleTurnCompleted(params: Record<string, unknown>): void {
    const threadId = typeof params.threadId === 'string' ? params.threadId : undefined
    const turn = object(params.turn, 'turn/completed turn')
    const turnId = typeof turn.id === 'string' ? turn.id : undefined
    if (threadId === undefined || turnId === undefined) return
    const run = this.runs.get(threadId)
    if (run === undefined || run.turnId !== turnId) return
    let terminal: CodexTerminalResult
    try {
      terminal = run.terminalFrom(turn)
    } catch (error: unknown) {
      terminal = {
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : String(error),
      }
    }
    run.settle(terminal)
  }

  private handleFatal(error: Error): void {
    const message = error instanceof Error ? error.message : String(error)
    for (const run of this.runs.values()) {
      run.settle({ status: 'failed', errorMessage: `codex-app-server-local: app-server connection lost: ${message}` })
    }
    this.connection?.close()
    this.connection = undefined
    this.child = undefined
  }

  private handleChildExit(): void {
    // The stream 'end'/'error' listeners normally fire first; this is the
    // last-resort sweep for a child that vanished without closing pipes.
    for (const run of this.runs.values()) {
      run.settle({ status: 'failed', errorMessage: 'codex-app-server-local: app-server exited unexpectedly' })
    }
    this.connection?.close()
    this.connection = undefined
    this.child = undefined
  }

  /** Terminate the child and await whole-tree exit. Idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const child = this.child
    this.connection?.close()
    this.connection = undefined
    this.child = undefined
    if (child === undefined) return
    child.terminate()
    await child.waitForExit()
  }
}

export function apply(ctx: Context, config: Config = { codexBin: '' }): void {
  const resolved = Config(config)
  if (resolved.codexBin.trim().length === 0 || !isAbsolute(resolved.codexBin)) {
    throw new Error('codex-app-server-local: codexBin must be the verified absolute path of the codex executable')
  }
  if (resolved.requestTimeoutMs !== undefined && resolved.requestTimeoutMs <= 0) {
    throw new Error('codex-app-server-local: requestTimeoutMs must be a positive number of milliseconds')
  }
  if (resolved.disposeGraceMs !== undefined && resolved.disposeGraceMs <= 0) {
    throw new Error('codex-app-server-local: disposeGraceMs must be a positive number of milliseconds')
  }
  ctx.provide('codex', new LocalCodexRuntime(ctx, ctx.subprocess, resolved))
}

function neverAborts(): AbortSignal {
  return new AbortController().signal
}
