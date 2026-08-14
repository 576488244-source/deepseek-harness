/**
 * Local Codex app-server connection: JSON-RPC framing over the shared
 * transport, the initialize/initialized handshake, the first-release request
 * whitelist, and approval-request routing. Wire-level concern only — thread
 * ownership, event projection, and run lifecycle belong to the runtime.
 * @module @deepseek-ai/dsh-codex-app-server-local/wire
 */

import type { Readable, Writable } from 'node:stream'
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'
import type { CodexApprovalDecision, CodexApprovalRequest, CodexThreadId, CodexTurnId } from '@deepseek-ai/dsh-codex'

type JsonObject = Record<string, unknown>

/** Client-initiated request methods this provider may send (first release). */
const ALLOWED_REQUEST_METHODS: ReadonlySet<string> = new Set([
  'initialize',
  'account/read',
  'account/rateLimits/read',
  'model/list',
  'configRequirements/read',
  'skills/list',
  'thread/start',
  'thread/resume',
  'thread/read',
  'thread/list',
  'thread/unsubscribe',
  'turn/start',
  'turn/steer',
  'turn/interrupt',
  'review/start',
])

/** Server-initiated approval request methods this provider answers. */
const APPROVAL_REQUEST_METHODS: ReadonlySet<string> = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
])

function object(value: unknown, label: string): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`codex-app-server-local: app-server returned invalid ${label}`)
  }
  return value as JsonObject
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`codex-app-server-local: app-server returned invalid ${label}`)
  }
  return value
}

/**
 * Normalize a wire approval params object into the seam's projected request.
 * @param method - the server request method name.
 * @param params - the wire params.
 * @returns the projected request.
 */
export function projectApprovalRequest(method: string, params: JsonObject): CodexApprovalRequest {
  const threadId = string(params.threadId, 'approval thread id') as CodexThreadId
  const turnId = string(params.turnId, 'approval turn id') as CodexTurnId
  const reason = typeof params.reason === 'string' ? params.reason : undefined
  switch (method) {
    case 'item/commandExecution/requestApproval': {
      const command = typeof params.command === 'string' && params.command.length > 0 ? params.command : undefined
      const cwd = typeof params.cwd === 'string' ? params.cwd : undefined
      const network = params.networkApprovalContext
      const host = network !== null && network !== undefined && typeof network === 'object'
        && typeof (network as JsonObject).host === 'string'
        ? (network as JsonObject).host as string
        : undefined
      const protocol = network !== null && network !== undefined && typeof network === 'object'
        && typeof (network as JsonObject).protocol === 'string'
        ? (network as JsonObject).protocol as string
        : undefined
      return {
        kind: host === undefined ? 'command' : 'network',
        threadId,
        turnId,
        ...command === undefined ? {} : { command },
        ...cwd === undefined ? {} : { cwd },
        ...host === undefined || protocol === undefined ? {} : { host, protocol },
        ...reason === undefined ? {} : { reason },
      }
    }
    case 'item/fileChange/requestApproval':
      return { kind: 'fileChange', threadId, turnId, ...reason === undefined ? {} : { reason } }
    case 'item/permissions/requestApproval':
      return { kind: 'permissions', threadId, turnId, ...reason === undefined ? {} : { reason } }
    default:
      return { kind: 'unknown', threadId, turnId }
  }
}

/** A notification listener: the raw wire method plus normalized params. */
export type WireNotificationHandler = (method: string, params: JsonObject) => void

/** A server-initiated approval router: answers the projected request. */
export type WireApprovalHandler = (request: CodexApprovalRequest) => Promise<CodexApprovalDecision>

/** Fatal-connection callback (stream error, closure, or protocol failure). */
export type WireFatalHandler = (error: Error) => void

/** Options for one connection. */
export interface CodexAppServerConnectionOptions {
  /** Client identity stamped on the initialize request. */
  readonly clientInfo: { readonly name: string; readonly title: string; readonly version: string }
  /** Notification sink; invoked synchronously per frame. */
  readonly onNotification: WireNotificationHandler
  /** Approval sink; its resolved decision is mapped back to the wire response. */
  readonly onApproval: WireApprovalHandler
  /** Fatal sink; the connection is unusable afterwards. */
  readonly onFatal: WireFatalHandler
}

/**
 * One app-server JSON-RPC connection. Requests go through the whitelist;
 * server-initiated approval requests route through the installed handler;
 * every other incoming request is refused loudly. Unknown notifications are
 * dropped (the runtime projects only the consumed subset).
 */
export class CodexAppServerConnection {
  private readonly transport: JsonRpcLineTransport
  private readonly fatal = Promise.withResolvers<never>()
  private closed = false
  private ready = false

  constructor(
    input: Readable,
    output: Writable,
    private readonly options: CodexAppServerConnectionOptions,
  ) {
    this.transport = new JsonRpcLineTransport(input, output)
    // A fatal can land after the last guarded operation settled; observe it.
    void this.fatal.promise.catch(() => {})
    this.transport.onRequest((method, params) => this.handleServerRequest(method, params))
    this.transport.onNotification((method, params) => {
      try {
        this.options.onNotification(method, params)
      } catch (error: unknown) {
        this.fail(error instanceof Error ? error : new Error(String(error)))
      }
    })
    input.on('error', this.onStreamError)
    input.on('end', this.onInputEnd)
    output.on('error', this.onStreamError)
  }

  /** Start reading app-server frames. */
  start(): void {
    this.transport.start()
  }

  /**
   * Run the required handshake and read the account summary. Until this
   * settles, {@link request} rejects locally — a pre-handshake call never
   * reaches the wire (matching the app-server's own `Not initialized` rule).
   * @param signal - aborts the handshake.
   * @returns the desensitized account facts.
   */
  async initialize(signal: AbortSignal): Promise<{ authType: 'chatgpt' | 'apikey' | 'other' | 'unknown'; planType: string | null }> {
    const { clientInfo } = this.options
    object(await this.guarded(this.transport.request('initialize', {
      clientInfo,
      capabilities: { experimentalApi: false, requestAttestation: false },
    }, signal), signal), 'initialize response')
    this.transport.notify('initialized')
    await this.guarded(this.transport.flush(), signal)
    const accountResponse = object(await this.guarded(this.transport.request('account/read', {}, signal), signal), 'account/read response')
    const account = accountResponse.account === null || accountResponse.account === undefined
      ? undefined
      : object(accountResponse.account, 'account/read account')
    const rawType = account === undefined ? undefined : account.type
    const authType = rawType === 'chatgpt' || rawType === 'apikey'
      ? rawType
      : account === undefined ? 'unknown' : 'other'
    const planType = account !== undefined && typeof account.planType === 'string' ? account.planType : null
    this.ready = true
    return { authType, planType }
  }

  /**
   * Send a whitelisted request and await its result. Rejects locally before
   * the handshake completes.
   * @param method - the app-server method.
   * @param params - request params.
   * @param signal - abandons the pending request.
   * @returns the wire result value.
   */
  request(method: string, params: JsonObject, signal?: AbortSignal): Promise<unknown> {
    if (!this.ready) {
      return Promise.reject(new Error('codex-app-server-local: app-server request before the initialize handshake'))
    }
    if (!ALLOWED_REQUEST_METHODS.has(method)) {
      return Promise.reject(new Error(`codex-app-server-local: app-server method not allowed: ${method}`))
    }
    return this.guarded(this.transport.request(method, params, signal), signal ?? neverAborts())
  }

  /**
   * Best-effort remote interruption of one turn.
   * @param threadId - the owning thread.
   * @param turnId - the active turn.
   */
  interrupt(threadId: string, turnId: string): void {
    if (this.closed) return
    void this.transport.request('turn/interrupt', { threadId, turnId }).catch(() => {})
  }

  /** Detach listeners and reject outstanding requests. Idempotent. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.transport.close()
  }

  private async guarded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
    return Promise.race([this.fatal.promise, raceAbort(pending, signal)])
  }

  private fail(error: Error): void {
    if (!this.closed) this.fatal.reject(error)
  }

  private readonly onStreamError = (error: Error): void => {
    this.options.onFatal(error)
  }

  private readonly onInputEnd = (): void => {
    this.options.onFatal(new Error('codex-app-server-local: app-server protocol stream closed'))
  }

  private async handleServerRequest(method: string, params: JsonObject): Promise<unknown> {
    try {
      if (method === 'account/login/start') {
        // Login must stay an explicit user action; this provider never starts one.
        throw new Error('codex-app-server-local: account login must be initiated by the user')
      }
      if (!APPROVAL_REQUEST_METHODS.has(method)) {
        throw new Error(`codex-app-server-local: unsupported app-server request ${JSON.stringify(method)}`)
      }
      const decision = await this.options.onApproval(projectApprovalRequest(method, params))
      if (method === 'item/permissions/requestApproval') {
        // accept echoes the requested profile; anything else grants nothing.
        const permissions = decision === 'accept' && params.permissions !== undefined && params.permissions !== null
          ? params.permissions
          : {}
        return { permissions, scope: 'turn' }
      }
      return { decision }
    } catch (error: unknown) {
      const normalized = error instanceof Error ? error : new Error(String(error))
      this.fail(normalized)
      throw normalized
    }
  }
}

/** Race one pending promise against an abort signal. */
function raceAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void pending.catch(() => {})
    return Promise.reject(abortError(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(abortError(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
    void pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(`codex-app-server-local: app-server request aborted: ${String(signal.reason)}`)
}

/** A never-aborting signal for requests the caller leaves uncancelled. */
function neverAborts(): AbortSignal {
  return new AbortController().signal
}
