// Local app-server provider tests over an in-memory fake child: handshake,
// whitelist, thread/turn lifecycle, out-of-order frames, approval routing,
// interruption, crash settlement, and disposal. No network, no real model.
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type {
  SubprocessHandle,
  SubprocessOutcome,
} from '@deepseek-ai/dsh-subprocess'
import type { CodexApprovalRequest, CodexDelegateOptions, CodexDelegationRequest, CodexRunEvent, CodexTerminalResult, CodexThreadId } from '@deepseek-ai/dsh-codex'
import { LocalCodexRuntime } from '../src/index.ts'

type JsonObject = Record<string, unknown>

const FAKE_BIN = 'C:\\fake\\codex.exe'

function delegation(overrides: Partial<CodexDelegationRequest> = {}): CodexDelegationRequest {
  return {
    reason: 'independent review',
    role: 'analysis',
    writeOwner: 'deepseek',
    cwd: 'C:\\workspace',
    scope: ['C:\\workspace'],
    expectedOutput: 'three observations',
    permissionMode: 'read-only',
    externalImpact: 'none',
    prompt: 'inspect the directory',
    ...overrides,
  }
}

/** One side of the fake child protocol: collect outbound frames, answer requests. */
class ProtocolPeer {
  private buffer = ''
  private readonly frames: JsonObject[] = []
  private readonly wakeups = new Set<() => void>()

  constructor(
    input: PassThrough,
    private readonly output: PassThrough,
  ) {
    input.on('data', (chunk: Buffer | string) => {
      this.buffer += chunk.toString()
      for (;;) {
        const newline = this.buffer.indexOf('\n')
        if (newline < 0) break
        const line = this.buffer.slice(0, newline)
        this.buffer = this.buffer.slice(newline + 1)
        if (line.trim().length > 0) this.frames.push(JSON.parse(line) as JsonObject)
      }
      for (const wake of this.wakeups) wake()
      this.wakeups.clear()
    })
  }

  async next(predicate: (frame: JsonObject) => boolean): Promise<JsonObject> {
    for (;;) {
      const index = this.frames.findIndex(predicate)
      if (index >= 0) return this.frames.splice(index, 1)[0]!
      await new Promise<void>((resolve) => { this.wakeups.add(resolve) })
    }
  }

  nextMethod(method: string): Promise<JsonObject> {
    return this.next(frame => frame.method === method)
  }

  nextResponse(id: unknown): Promise<JsonObject> {
    return this.next(frame => frame.id === id && frame.method === undefined)
  }

  send(...frames: readonly JsonObject[]): void {
    this.output.write(`${frames.map(frame => JSON.stringify(frame)).join('\n')}\n`)
  }

  respond(requestFrame: JsonObject, result: unknown): void {
    this.send({ id: requestFrame.id, result })
  }

  error(requestFrame: JsonObject, message: string): void {
    this.send({ id: requestFrame.id, error: { code: -32600, message } })
  }
}

interface FakeChild {
  readonly handle: SubprocessHandle
  readonly peer: ProtocolPeer
  readonly fromChild: PassThrough
  readonly toChild: PassThrough
  readonly terminate: ReturnType<typeof vi.fn>
  readonly waitForExit: ReturnType<typeof vi.fn>
  readonly exit: (outcome?: SubprocessOutcome) => void
}

function fakeChild(): FakeChild {
  const fromChild = new PassThrough()
  const toChild = new PassThrough()
  // The peer reads the provider's outbound frames (child stdin) and writes
  // responses into the provider's inbound stream (child stdout).
  const peer = new ProtocolPeer(fromChild, toChild)
  let exited = false
  let resolveDone!: (outcome: SubprocessOutcome) => void
  const done = new Promise<SubprocessOutcome>((resolve) => { resolveDone = resolve })
  const settleOutcome = (outcome: SubprocessOutcome): void => {
    if (exited) return
    exited = true
    resolveDone(outcome)
  }
  // Termination settles the outcome, mirroring the real handle's close facts.
  const terminate = vi.fn(() => { settleOutcome({ exitCode: 0, signal: 'SIGTERM' }) })
  const waitForExit = vi.fn(async () => {
    await done
    return true
  })
  const handle = {
    pid: 4242,
    stdin: fromChild,
    stdout: toChild,
    stderr: undefined,
    collected: {},
    done,
    terminate,
    waitForExit,
  } as unknown as SubprocessHandle
  return {
    handle,
    peer,
    fromChild,
    toChild,
    terminate,
    waitForExit,
    exit: (outcome: SubprocessOutcome = { exitCode: 0, signal: null }) => { settleOutcome(outcome) },
  }
}

interface Harness {
  readonly ctx: Context
  readonly runtime: LocalCodexRuntime
  readonly child: FakeChild
}

async function boot(): Promise<Harness> {
  const ctx = new Context()
  const child = fakeChild()
  const mockSubprocess = {
    resolveExecutable: vi.fn(async (command: string) => command),
    spawn: vi.fn(() => child.handle),
  }
  ctx.provide('subprocess', mockSubprocess)
  const runtime = new LocalCodexRuntime(ctx, mockSubprocess as never, { codexBin: FAKE_BIN })
  ctx.provide('codex', runtime)
  return { ctx, runtime, child }
}

/** Play the standard fake-child handshake up to initialize+initialized. */
async function playHandshake(peer: ProtocolPeer): Promise<void> {
  const init = await peer.nextMethod('initialize')
  peer.respond(init, { userAgent: 'fake', codexHome: 'C:\\fake\\.codex', platformFamily: 'windows', platformOs: 'windows' })
  await peer.nextMethod('initialized')
}

/** Collect one run's events into kinds plus the terminal result. */
async function collect(run: { events: AsyncIterable<CodexRunEvent>; terminal: Promise<CodexTerminalResult> }) {
  const kinds: string[] = []
  const texts: string[] = []
  const consumed = (async () => {
    for await (const event of run.events) {
      kinds.push(event.kind)
      if (event.kind === 'agent-message-delta' || event.kind === 'plan-delta') texts.push(event.text)
    }
  })()
  const terminal = await Promise.all([consumed, run.terminal]).then(([, result]) => result)
  return { kinds, texts, terminal }
}

async function idle(): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve) })
}

const VALID_REQUEST: CodexDelegationRequest = delegation()

describe('LocalCodexRuntime over an in-memory fake child', () => {
  it('account() completes the handshake and reads desensitized facts', async () => {
    const harness = await boot()
    const accountPromise = harness.runtime.account()
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    await expect(accountPromise).resolves.toEqual({ authType: 'chatgpt', planType: 'pro', rateLimitUsedPercent: null })
    await harness.ctx.fiber.dispose()
  })

  it('delegate runs a read-only turn to completion with projected events', async () => {
    const harness = await boot()
    const runPromise = harness.runtime.delegate(VALID_REQUEST)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })

    const threadStart = await harness.child.peer.nextMethod('thread/start')
    expect(threadStart.params).toMatchObject({ cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request' })
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-1', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })

    const turnStart = await harness.child.peer.nextMethod('turn/start')
    expect(turnStart.params).toMatchObject({
      threadId: 'thread-1',
      approvalPolicy: 'on-request',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    })
    expect((turnStart.params as JsonObject).input).toEqual([{ type: 'text', text: 'inspect the directory', text_elements: [] }])
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-1' } })

    const run = await runPromise
    const collectionPromise = collect(run)
    harness.child.peer.send(
      { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'inProgress' } } },
      { method: 'item/plan/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'i1', delta: 'plan text' } },
      { method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'i2', delta: 'hello ' } },
      { method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'i2', delta: 'world' } },
      { method: 'item/commandExecution/outputDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'i3', delta: 'out' } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', completedAtMs: 1, item: { type: 'commandExecution', id: 'i3', command: 'ls', commandActions: [], cwd: 'C:\\workspace', aggregatedOutput: 'file', exitCode: 0, status: 'completed' } } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', completedAtMs: 1, item: { type: 'fileChange', id: 'i4', changes: [{ path: 'a' }, { path: 'b' }], status: 'applied' } } },
      { method: 'thread/tokenUsage/updated', params: { threadId: 'thread-1', turnId: 'turn-1', tokenUsage: { last: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 14 }, total: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 14 }, modelContextWindow: 1000 } } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', completedAtMs: 1, item: { type: 'agentMessage', id: 'i2', text: 'final answer', phase: 'final_answer' } } },
      { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } },
    )
    const { kinds, texts, terminal } = await collectionPromise
    expect(terminal.status).toBe('completed')
    expect(terminal.finalAnswer).toBe('final answer')
    expect(terminal.tokens).toEqual({ input: 10, output: 4 })
    expect(kinds).toContain('plan-delta')
    expect(kinds).toContain('agent-message-delta')
    expect(kinds).toContain('command-delta')
    expect(kinds).toContain('command-completed')
    expect(kinds).toContain('file-change-completed')
    expect(kinds).toContain('token-usage')
    expect(texts.join('')).toBe('plan texthello world')
    await harness.ctx.fiber.dispose()
  })

  it('buffers notifications that arrive before the turn/start response', async () => {
    const harness = await boot()
    const runPromise = harness.runtime.delegate(VALID_REQUEST)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-2', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    // Frames land BEFORE the response: the provider must buffer, not drop.
    harness.child.peer.send(
      { method: 'turn/started', params: { threadId: 'thread-2', turn: { id: 'turn-2', status: 'inProgress' } } },
      { method: 'item/agentMessage/delta', params: { threadId: 'thread-2', turnId: 'turn-2', itemId: 'i1', delta: 'early' } },
      { method: 'turn/completed', params: { threadId: 'thread-2', turn: { id: 'turn-2', status: 'completed' } } },
    )
    await idle()
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-2' } })
    const run = await runPromise
    const { kinds, texts, terminal } = await collect(run)
    expect(terminal.status).toBe('completed')
    expect(texts.join('')).toBe('early')
    expect(kinds).toContain('agent-message-delta')
    await harness.ctx.fiber.dispose()
  })

  it('routes command approvals through the handler and answers the wire request', async () => {
    const harness = await boot()
    const approvalHandler = vi.fn(async () => 'accept' as const)
    const options: CodexDelegateOptions = { approvalHandler }
    const runPromise = harness.runtime.delegate(VALID_REQUEST, options)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-3', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-3' } })
    await runPromise

    harness.child.peer.send({
      method: 'item/commandExecution/requestApproval',
      id: 'sr-1',
      params: {
        itemId: 'i9',
        startedAtMs: 1,
        threadId: 'thread-3',
        turnId: 'turn-3',
        command: 'git push',
        cwd: 'C:\\workspace',
        networkApprovalContext: null,
        reason: null,
      },
    })
    const response = await harness.child.peer.nextResponse('sr-1')
    expect(response.result).toEqual({ decision: 'accept' })
    expect(approvalHandler).toHaveBeenCalledTimes(1)
    const firstCall = approvalHandler.mock.calls[0] as unknown as [CodexApprovalRequest]
    expect(firstCall[0]).toMatchObject({ kind: 'command', threadId: 'thread-3', turnId: 'turn-3', command: 'git push' })
    await harness.ctx.fiber.dispose()
  })

  it('declines approvals when no responder is installed (fail closed)', async () => {
    const harness = await boot()
    const runPromise = harness.runtime.delegate(VALID_REQUEST)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-4', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-4' } })
    await runPromise

    harness.child.peer.send({
      method: 'item/fileChange/requestApproval',
      id: 'sr-2',
      params: { itemId: 'i9', startedAtMs: 1, threadId: 'thread-4', turnId: 'turn-4', reason: null },
    })
    const response = await harness.child.peer.nextResponse('sr-2')
    expect(response.result).toEqual({ decision: 'decline' })
    await harness.ctx.fiber.dispose()
  })

  it('maps a permissions approval to the granted-profile wire shape', async () => {
    const harness = await boot()
    const options: CodexDelegateOptions = { approvalHandler: async () => 'decline' as const }
    const runPromise = harness.runtime.delegate(VALID_REQUEST, options)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-5', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-5' } })
    await runPromise

    harness.child.peer.send({
      method: 'item/permissions/requestApproval',
      id: 'sr-3',
      params: { cwd: 'C:\\workspace', itemId: 'i9', startedAtMs: 1, threadId: 'thread-5', turnId: 'turn-5', permissions: { fileSystem: { read: ['C:\\other'] } }, reason: null },
    })
    const response = await harness.child.peer.nextResponse('sr-3')
    expect(response.result).toEqual({ permissions: {}, scope: 'turn' })
    await harness.ctx.fiber.dispose()
  })

  it('interrupt() sends turn/interrupt with the run ids', async () => {
    const harness = await boot()
    const runPromise = harness.runtime.delegate(VALID_REQUEST)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-6', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-6' } })
    const run = await runPromise
    run.interrupt()
    const frame = await harness.child.peer.nextMethod('turn/interrupt')
    expect(frame.params).toEqual({ threadId: 'thread-6', turnId: 'turn-6' })
    await harness.ctx.fiber.dispose()
  })

  it('settles active runs failed when the child crashes', async () => {
    const harness = await boot()
    const runPromise = harness.runtime.delegate(VALID_REQUEST)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-7', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-7' } })
    const run = await runPromise
    const terminalPromise = run.terminal
    harness.child.exit({ exitCode: 7, signal: null })
    await expect(terminalPromise).resolves.toMatchObject({ status: 'failed' })
    expect(harness.runtime.status()).toEqual({ connected: false, activeRuns: 0 })
    await harness.ctx.fiber.dispose()
  })

  it('rejects a delegation whose write owner conflicts with workspace-write', async () => {
    const harness = await boot()
    await expect(harness.runtime.delegate(delegation({ writeOwner: 'deepseek', permissionMode: 'workspace-write' })))
      .rejects.toThrow('writeOwner')
    await harness.ctx.fiber.dispose()
  })

  it('forces read-only for analysis roles regardless of requested mode', async () => {
    const harness = await boot()
    await expect(harness.runtime.delegate(delegation({ role: 'analysis', writeOwner: 'codex', permissionMode: 'workspace-write' })))
      .rejects.toThrow('read-only')
    await harness.ctx.fiber.dispose()
  })

  it('rejects a non-absolute delegation cwd before any spawn', async () => {
    const harness = await boot()
    await expect(harness.runtime.delegate(delegation({ cwd: 'relative\\path' })))
      .rejects.toThrow('absolute')
    await harness.ctx.fiber.dispose()
  })

  it('continues an existing thread through thread/resume', async () => {
    const harness = await boot()
    const options: CodexDelegateOptions = { threadId: 'thread-9' as CodexThreadId }
    const runPromise = harness.runtime.delegate(VALID_REQUEST, options)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const resume = await harness.child.peer.nextMethod('thread/resume')
    expect(resume.params).toMatchObject({ threadId: 'thread-9', sandbox: 'read-only' })
    harness.child.peer.respond(resume, { thread: { id: 'thread-9', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-9' } })
    const run = await runPromise
    expect(run.threadId).toBe('thread-9')
    harness.child.peer.send({ method: 'turn/completed', params: { threadId: 'thread-9', turn: { id: 'turn-9', status: 'completed' } } })
    await expect(run.terminal).resolves.toMatchObject({ status: 'completed' })
    await harness.ctx.fiber.dispose()
  })

  it('rejects a second run on a thread that already has an active run', async () => {
    const harness = await boot()
    const first = harness.runtime.delegate(VALID_REQUEST)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-10', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-10' } })
    await first
    await expect(harness.runtime.delegate(VALID_REQUEST, { threadId: 'thread-10' as CodexThreadId }))
      .rejects.toThrow('active run')
    await harness.ctx.fiber.dispose()
  })

  it('maps an invalid wire terminal status to a failed terminal', async () => {
    const harness = await boot()
    const runPromise = harness.runtime.delegate(VALID_REQUEST)
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    const threadStart = await harness.child.peer.nextMethod('thread/start')
    harness.child.peer.respond(threadStart, { thread: { id: 'thread-11', ephemeral: false }, cwd: 'C:\\workspace', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'fake', modelProvider: 'openai' })
    const turnStart = await harness.child.peer.nextMethod('turn/start')
    harness.child.peer.respond(turnStart, { turn: { id: 'turn-11' } })
    const run = await runPromise
    harness.child.peer.send({ method: 'turn/completed', params: { threadId: 'thread-11', turn: { id: 'turn-11', status: 'exploded' } } })
    await expect(run.terminal).resolves.toMatchObject({ status: 'failed' })
    await harness.ctx.fiber.dispose()
  })

  it('dispose terminates the child and waits for its exit', async () => {
    const harness = await boot()
    const accountPromise = harness.runtime.account()
    await playHandshake(harness.child.peer)
    const accountRequest = await harness.child.peer.nextMethod('account/read')
    harness.child.peer.respond(accountRequest, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    await expect(accountPromise).resolves.toBeDefined()
    await harness.ctx.fiber.dispose()
    expect(harness.child.terminate).toHaveBeenCalled()
    expect(harness.child.waitForExit).toHaveBeenCalled()
  })
})
