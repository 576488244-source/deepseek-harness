// Tool consumer tests over a mocked codex service: server-side permission
// rebuild, approval routing, session-thread binding, and registry disposal.
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { CallId } from '@deepseek-ai/dsh-llm'
import AgentRegistry, { Inbox } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  CodexApprovalDecision,
  CodexApprovalRequest,
  CodexDelegationRequest,
  CodexRunEvent,
  CodexRunHandle,
  CodexThreadId,
  CodexTurnId,
} from '@deepseek-ai/dsh-codex'
import * as ToolCodex from '../src/index.ts'

type JsonObject = Record<string, unknown>

function fakeRun(threadId: string, finalAnswer?: string): CodexRunHandle {
  const turnId = 'turn-1' as CodexTurnId
  async function* events(): AsyncGenerator<CodexRunEvent> {
    yield { kind: 'agent-message-delta', text: 'partial ' }
    yield { kind: 'token-usage', inputTokens: 3, outputTokens: 2 }
  }
  return {
    threadId: threadId as CodexThreadId,
    turnId,
    events: events(),
    terminal: Promise.resolve(finalAnswer === undefined
      ? { status: 'failed', errorMessage: 'boom' }
      : { status: 'completed', finalAnswer, tokens: { input: 3, output: 2 } }),
    interrupt: vi.fn(() => {}),
  }
}

interface Harness {
  readonly ctx: Context
  readonly codex: {
    account: ReturnType<typeof vi.fn>
    delegate: ReturnType<typeof vi.fn>
    interrupt: ReturnType<typeof vi.fn>
    status: ReturnType<typeof vi.fn>
  }
  readonly approval: { request: ReturnType<typeof vi.fn> }
  readonly agent: Agent
}

async function boot(approvalOutcome: string = 'allowed-once'): Promise<Harness> {
  const ctx = new Context()
  const codex = {
    account: vi.fn(async () => ({ authType: 'chatgpt' as const, planType: 'pro', rateLimitUsedPercent: 42 })),
    delegate: vi.fn(async (_request: CodexDelegationRequest, _options?: { approvalHandler?: (request: CodexApprovalRequest) => Promise<CodexApprovalDecision> }) => fakeRun('thread-1', 'the answer')),
    interrupt: vi.fn(async () => {}),
    status: vi.fn(() => ({ connected: true, activeRuns: 0 })),
  }
  const approval = { request: vi.fn(async () => approvalOutcome) }
  ctx.provide('codex', codex)
  ctx.provide('approval', approval)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(AgentRegistry)
  const scope = ctx.plugin(() => {})
  const id = SessionId('codex-tool-agent')
  const session = ctx.sessions.prepare(id, { meta: { cwd: 'C:\\workspace' } })
  ctx.sessions.enter(session)
  const agent: Agent = {
    id,
    options: {},
    session,
    inbox: new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} }),
    status: 'idle',
    ctx: scope.ctx,
    followup: () => {}, steer: () => {}, inject: () => {}, send: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  ctx.agents.register(agent)
  await ctx.plugin(ToolCodex)
  return { ctx, codex, approval, agent }
}

async function execute(harness: Harness, name: string, args: JsonObject) {
  return harness.ctx.tools.execute({
    signal: new AbortController().signal,
    callId: CallId(`call-${name}`),
    name,
    arguments: args,
    agent: harness.agent,
  })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

const DELEGATE_ARGS = {
  reason: 'independent review',
  role: 'analysis',
  write_owner: 'deepseek',
  permission_mode: 'workspace-write',
  external_impact: 'none',
  expected_output: 'observations',
  prompt: 'inspect',
}

describe('tool-codex consumer', () => {
  it('forces read-only when the write owner is not codex, before the provider runs', async () => {
    const harness = await boot()
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(harness.codex.delegate).toHaveBeenCalledTimes(1)
    const request = harness.codex.delegate.mock.calls[0]?.[0] as CodexDelegationRequest
    expect(request.writeOwner).toBe('deepseek')
    expect(request.permissionMode).toBe('read-only')
    await harness.ctx.fiber.dispose()
  })

  it('renders the run result with the bound thread id and final answer', async () => {
    const harness = await boot()
    const result = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(result.isError).toBe(false)
    const rendered = text(result)
    expect(rendered).toContain('thread-1')
    expect(rendered).toContain('the answer')
    await harness.ctx.fiber.dispose()
  })

  it('codex_continue reuses the session-bound thread without explicit id', async () => {
    const harness = await boot()
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    const result = await execute(harness, 'codex_continue', { prompt: 'follow up' })
    expect(result.isError).toBe(false)
    const options = harness.codex.delegate.mock.calls[1]?.[1] as { threadId?: string }
    expect(options.threadId).toBe('thread-1')
    const request = harness.codex.delegate.mock.calls[1]?.[0] as CodexDelegationRequest
    expect(request.prompt).toBe('follow up')
    await harness.ctx.fiber.dispose()
  })

  it('codex_continue fails loudly without a bound thread', async () => {
    const harness = await boot()
    const result = await execute(harness, 'codex_continue', { prompt: 'follow up' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('no Codex thread is bound')
    await harness.ctx.fiber.dispose()
  })

  it('codex_interrupt targets the bound thread', async () => {
    const harness = await boot()
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    const result = await execute(harness, 'codex_interrupt', {})
    expect(result.isError).toBe(false)
    expect(harness.codex.interrupt).toHaveBeenCalledWith('thread-1')
    await harness.ctx.fiber.dispose()
  })

  it('codex_status reports connection, account, and bound thread', async () => {
    const harness = await boot()
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    const result = await execute(harness, 'codex_status', {})
    const rendered = text(result)
    expect(rendered).toContain('connected: true')
    expect(rendered).toContain('chatgpt')
    expect(rendered).toContain('boundThread: thread-1')
    await harness.ctx.fiber.dispose()
  })

  it('routes server approvals through ctx.approval and maps rejection to decline', async () => {
    const harness = await boot('rejected')
    // auto-read-only admits the read-only delegation, so the rejection lands
    // on the run-level approval handler, not the delegation confirmation.
    harness.agent.session.append('codex/mode', { kind: 'codex/mode', version: 1, mode: 'auto-read-only' })
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    const options = harness.codex.delegate.mock.calls[0]?.[1] as {
      approvalHandler: (request: CodexApprovalRequest) => Promise<CodexApprovalDecision>
    }
    const decision = await options.approvalHandler({ kind: 'command', threadId: 'thread-1' as CodexThreadId, turnId: 'turn-1' as never, command: 'git push' })
    expect(decision).toBe('decline')
    const approvalCalls = harness.approval.request.mock.calls as unknown as JsonObject[][]
    expect(approvalCalls.some(call => String((call[0] as JsonObject).reason).includes('git push'))).toBe(true)
    await harness.ctx.fiber.dispose()
  })

  it('maps an allowed approval to accept', async () => {
    const harness = await boot('allowed-once')
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    const options = harness.codex.delegate.mock.calls[0]?.[1] as {
      approvalHandler: (request: CodexApprovalRequest) => Promise<CodexApprovalDecision>
    }
    await expect(options.approvalHandler({ kind: 'fileChange', threadId: 'thread-1' as CodexThreadId, turnId: 'turn-1' as never }))
      .resolves.toBe('accept')
    await harness.ctx.fiber.dispose()
  })

  it('renders a failed terminal as an error result', async () => {
    const harness = await boot()
    harness.codex.delegate.mockResolvedValueOnce(fakeRun('thread-2'))
    const result = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(text(result)).toContain('thread-2')
    expect(text(result)).toContain('boom')
    await harness.ctx.fiber.dispose()
  })

  it('disposes all four tool registrations with the plugin fiber', async () => {
    const harness = await boot()
    const names = harness.ctx.tools.schemas().map(schema => schema.name)
    expect(names).toContain('codex_delegate')
    expect(names).toContain('codex_continue')
    expect(names).toContain('codex_interrupt')
    expect(names).toContain('codex_status')
    await harness.ctx.fiber.dispose()
    // A fresh runtime in the same process must not see the disposed tools.
    const fresh = new Context()
    await fresh.plugin(SystemPrompt)
    await fresh.plugin(ToolRuntime)
    expect(fresh.tools.schemas().map(schema => schema.name)).not.toContain('codex_delegate')
    await fresh.fiber.dispose()
  })

  it('rejects delegation when the session mode is off, before any provider call', async () => {
    const harness = await boot()
    harness.agent.session.append('codex/mode', { kind: 'codex/mode', version: 1, mode: 'off' })
    const result = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('off for this session')
    expect(harness.codex.delegate).not.toHaveBeenCalled()
    await harness.ctx.fiber.dispose()
  })

  it('ask mode confirms every delegation through ctx.approval', async () => {
    const harness = await boot('allowed-once')
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(harness.approval.request).toHaveBeenCalledTimes(1)
    const req = harness.approval.request.mock.calls[0]?.[0] as JsonObject
    expect(String(req.reason)).toContain('消耗一次 Codex 账户额度')
    await harness.ctx.fiber.dispose()
  })

  it('ask mode rejects an unconfirmed delegation without touching the provider', async () => {
    const harness = await boot('rejected')
    const result = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('not confirmed')
    expect(harness.codex.delegate).not.toHaveBeenCalled()
    await harness.ctx.fiber.dispose()
  })

  it('auto-read-only admits read-only delegations without confirmation', async () => {
    const harness = await boot('rejected')
    harness.agent.session.append('codex/mode', { kind: 'codex/mode', version: 1, mode: 'auto-read-only' })
    const result = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(result.isError).toBe(false)
    expect(harness.approval.request).not.toHaveBeenCalled()
    expect(harness.codex.delegate).toHaveBeenCalledTimes(1)
    await harness.ctx.fiber.dispose()
  })

  it('auto-read-only still confirms workspace-write delegations', async () => {
    const harness = await boot('rejected')
    harness.agent.session.append('codex/mode', { kind: 'codex/mode', version: 1, mode: 'auto-read-only' })
    const writeArgs = {
      ...DELEGATE_ARGS,
      write_owner: 'codex',
      permission_mode: 'workspace-write',
      role: 'implementation',
    }
    const result = await execute(harness, 'codex_delegate', writeArgs)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('not confirmed')
    expect(harness.approval.request).toHaveBeenCalledTimes(1)
    expect(harness.codex.delegate).not.toHaveBeenCalled()
    await harness.ctx.fiber.dispose()
  })

  it('enforces the per-session turn budget', async () => {
    const harness = await boot()
    harness.agent.session.append('codex/mode', { kind: 'codex/mode', version: 1, mode: 'auto-read-only' })
    // The default budget is 8 turns; 9 calls must reject the ninth.
    for (let index = 0; index < 8; index++) {
      const result = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
      expect(result.isError).toBe(false)
    }
    const over = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(over.isError).toBe(true)
    expect(text(over)).toContain('budget')
    await harness.ctx.fiber.dispose()
  })

  it('/codex-mode shows and switches the session mode durably', async () => {
    const harness = await boot()
    const show = await harness.ctx.commands.execute(harness.agent, '/codex-mode', new AbortController().signal)
    expect(show?.result).toMatchObject({ kind: 'success' })
    const showText = show?.result
    expect(showText?.kind === 'success' ? showText.text : '').toContain('ask')
    const switchResult = await harness.ctx.commands.execute(harness.agent, '/codex-mode off', new AbortController().signal)
    expect(switchResult?.result).toEqual({ kind: 'success', text: 'Codex collaboration mode set to off.' })
    expect(harness.agent.session.events.some(event => event.type === 'codex/mode')).toBe(true)
    const result = await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('off for this session')
    await harness.ctx.fiber.dispose()
  })

  it('/codex-mode rejects unknown modes', async () => {
    const harness = await boot()
    const result = await harness.ctx.commands.execute(harness.agent, '/codex-mode turbo', new AbortController().signal)
    expect(result?.result).toMatchObject({ kind: 'error' })
    await harness.ctx.fiber.dispose()
  })

  it('appends throttled running snapshots and an authoritative terminal snapshot to the session log', async () => {
    const harness = await boot()
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    const runs = harness.agent.session.events.filter(event => event.type === 'codex/run')
    expect(runs.length).toBeGreaterThanOrEqual(2)
    const terminal = runs[runs.length - 1]?.data
    expect(terminal).toMatchObject({
      kind: 'codex/run',
      version: 1,
      status: 'completed',
      threadId: 'thread-1',
      tool: 'codex_delegate',
      mode: 'ask',
      finalAnswer: 'the answer',
      inputTokens: 3,
      outputTokens: 2,
    })
    expect(terminal?.messageText).toContain('partial ')
    expect(terminal?.connection).toEqual({ authType: 'chatgpt', planType: 'pro' })
    await harness.ctx.fiber.dispose()
  })

  it('drives the registered codex projection unit to the newest-first terminal view', async () => {
    const harness = await boot()
    await execute(harness, 'codex_delegate', DELEGATE_ARGS)
    const snapshot = harness.ctx.sessionProjections.snapshot(harness.agent.session)
    expect(snapshot.values.codex?.length).toBe(1)
    expect(snapshot.values.codex?.[0]).toMatchObject({
      threadId: 'thread-1',
      status: 'completed',
      finalAnswer: 'the answer',
    })
    await harness.ctx.fiber.dispose()
  })
})
