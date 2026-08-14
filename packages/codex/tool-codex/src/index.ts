/**
 * Model-facing Consumer of the `ctx.codex` collaboration seam: the four
 * delegation tools. The consumer rebuilds server-side facts before calling
 * the provider 鈥?cwd from the calling session, write ownership from the
 * stated role, permission mode enforced by write-owner rules 鈥?so a model
 * argument never becomes an executable path or permission grant by itself.
 * Session-to-thread binding lives here (in-process, first release); approval
 * requests route through the shared `ctx.approval` channel and fail closed.
 * @module @deepseek-ai/dsh-tool-codex
 */

import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { ZodType } from 'zod'
import { defineTool, TOOL_ABORTED } from '@deepseek-ai/dsh-tools'
import type { GenericCallView, ToolExecution, ToolResult, ToolResultView } from '@deepseek-ai/dsh-tools'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-session-projection'
import { CODEX_COLLABORATION_MODES, codexProjectionView, foldCodexMode } from '@deepseek-ai/dsh-codex'
import type {
  CodexApprovalDecision,
  CodexApprovalRequest,
  CodexCollaborationMode,
  CodexDelegationRequest,
  CodexExternalImpact,
  CodexPermissionMode,
  CodexProjection,
  CodexRole,
  CodexRunCommand,
  CodexRunHandle,
  CodexRunSnapshot,
  CodexThreadId,
  CodexWriteOwner,
} from '@deepseek-ai/dsh-codex'

export const name = 'tool-codex'
export const inject = ['tools', 'codex', 'approval', 'systemPrompt', 'commands']

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /**
     * The session's latest Codex run snapshots, newest-first (each `codex/run`
     * event carries the complete current state, so the fold is last-wins).
     */
    codex: CodexProjection
  }
}

/** Runtime configuration schema for the codex tool plugin. */
export interface Config {
  /** Cap on collected run-event text per delegation, in characters. */
  maxEventTextChars?: number
  /** Deployment-default collaboration mode; a session's `/codex-mode` pins otherwise. */
  mode?: CodexCollaborationMode
  /** Maximum Codex turns per session; delegations beyond it are rejected. */
  maxTurnsPerSession?: number
  /** Maximum accumulated Codex tokens per session; delegations beyond it are rejected. */
  maxTokensPerSession?: number
}

/** Schemastery configuration for the codex tool plugin. */
export const Config: z<Config> = z.object({
  maxEventTextChars: z.number(),
  mode: z.union(CODEX_COLLABORATION_MODES as CodexCollaborationMode[]),
  maxTurnsPerSession: z.number(),
  maxTokensPerSession: z.number(),
})

/** Parsed delegate-tool args after the registry's schema checks. */
interface DelegateArgs {
  reason: string
  role: string
  write_owner: string
  permission_mode: string
  external_impact: string
  cwd?: string
  scope?: string[]
  expected_output: string
  prompt: string
  thread_id?: string
}

/** Parsed continue-tool args. */
interface ContinueArgs {
  prompt: string
  thread_id?: string
}

/** Parsed interrupt-tool args. */
interface InterruptArgs {
  thread_id?: string
}

const ROLES: readonly CodexRole[] = ['analysis', 'review', 'implementation']
const WRITE_OWNERS: readonly CodexWriteOwner[] = ['deepseek', 'codex', 'none']
const PERMISSION_MODES: readonly CodexPermissionMode[] = ['read-only', 'workspace-write']
const EXTERNAL_IMPACTS: readonly CodexExternalImpact[] = [
  'none', 'network', 'paid', 'publish', 'send', 'upload', 'delete', 'deploy',
]

/** Session-local binding: the thread plus the last delegation's rebuildable facts. */
interface SessionBinding {
  threadId: CodexThreadId
  last: CodexDelegationRequest
}

/**
 * The tool plugin. Session bindings are process-local maps keyed by session
 * id; they vanish with the Harness (recovery from durable session facts is a
 * later release's concern 鈥?the thread id itself is model-visible in tool
 * results and thus replayable from the session log).
 */
export function apply(ctx: Context, config: Config = {}): void {
  const resolved = Config(config)
  if (resolved.maxEventTextChars !== undefined && resolved.maxEventTextChars <= 0) {
    throw new Error('tool-codex: maxEventTextChars must be a positive number of characters')
  }
  if (resolved.maxTurnsPerSession !== undefined && resolved.maxTurnsPerSession <= 0) {
    throw new Error('tool-codex: maxTurnsPerSession must be a positive number of turns')
  }
  if (resolved.maxTokensPerSession !== undefined && resolved.maxTokensPerSession <= 0) {
    throw new Error('tool-codex: maxTokensPerSession must be a positive number of tokens')
  }
  const defaultMode: CodexCollaborationMode = resolved.mode !== undefined
    && CODEX_COLLABORATION_MODES.includes(resolved.mode)
    ? resolved.mode
    : 'ask'
  const eventBudget = resolved.maxEventTextChars ?? 32000
  const maxTurns = resolved.maxTurnsPerSession ?? 8
  const maxTokens = resolved.maxTokensPerSession ?? 200000
  const bindings = new Map<string, SessionBinding>()

  /** Per-session delegation budget: consumed turns and accumulated tokens. */
  const budgets = new Map<string, { turns: number; tokens: number }>()

  /** Resolve this session's effective mode from durable facts plus the default. */
  function sessionMode(exec: ToolExecution): CodexCollaborationMode {
    const session = exec.agent?.session
    if (session === undefined) return 'off'
    return foldCodexMode(session.events, defaultMode)
  }

  /** Enforce the per-session turn and token budgets; the caller counts as one turn. */
  function checkBudget(exec: ToolExecution): void {
    if (exec.agent === undefined) return
    const budget = budgets.get(exec.agent.session.id) ?? { turns: 0, tokens: 0 }
    if (budget.turns + 1 > maxTurns) {
      throw new Error(`codex: this session exhausted its ${maxTurns}-turn Codex budget; raise maxTurnsPerSession to continue`)
    }
    if (budget.tokens >= maxTokens) {
      throw new Error(`codex: this session exhausted its ${maxTokens}-token Codex budget; raise maxTokensPerSession to continue`)
    }
    budgets.set(exec.agent.session.id, { ...budget, turns: budget.turns + 1 })
  }

  /** Ask the user to confirm one delegation through the shared channel. */
  async function confirmDelegation(
    delegation: CodexDelegationRequest,
    exec: ToolExecution,
  ): Promise<boolean> {
    if (exec.agent === undefined) return false
    const outcome = await ctx.approval.request({
      agent: exec.agent,
      toolName: 'codex_delegate',
      reason: `Codex 委派（${delegation.role}，${delegation.permissionMode}，externalImpact ${delegation.externalImpact}）将消耗一次 Codex 账户额度：${delegation.reason}`,
      signal: exec.signal,
    })
    return outcome === 'allowed-once'
  }

  /** Fold one run's reported tokens into the session budget after settlement. */
  function accumulateTokens(exec: ToolExecution, run: CodexRunHandle): void {
    const agent = exec.agent
    if (agent === undefined) return
    void run.terminal.then((terminal) => {
      const tokens = terminal.tokens
      if (tokens === undefined) return
      const budget = budgets.get(agent.session.id) ?? { turns: 0, tokens: 0 }
      budgets.set(agent.session.id, { ...budget, tokens: budget.tokens + tokens.input + tokens.output })
    })
  }

  // Model-facing delegation policy: when to delegate, and what the modes gate.
  ctx.systemPrompt.section({
    name: 'tool:codex',
    order: 200,
    text: 'Delegate to Codex only for independent review, complex code analysis, plan validation, or an explicit user request for collaboration. '
      + 'Do not delegate simple questions or repeated summaries of the same facts. '
      + 'The session collaboration mode gates delegation: off forbids it, ask requires user confirmation per delegation, '
      + 'and auto-read-only admits read-only analysis without confirmation while every write, command, or network action still requires approval.',
  })

  // The `codex` projection unit: newest-first run snapshots, last-write-wins
  // per thread, seeded from the log tail and updated by session frames — the
  // collaboration view's live data channel (see ui-codex).
  const codexProjectionSchema: ZodType<CodexProjection> = zod.array(zod.object({
    kind: zod.literal('codex/run'),
    version: zod.literal(1),
    threadId: zod.string().min(1),
    tool: zod.union([zod.literal('codex_delegate'), zod.literal('codex_continue')]),
    status: zod.union([zod.literal('running'), zod.literal('completed'), zod.literal('failed'), zod.literal('interrupted')]),
    mode: zod.union([zod.literal('off'), zod.literal('ask'), zod.literal('auto-read-only')]),
    role: zod.string().optional(),
    writeOwner: zod.string().optional(),
    permissionMode: zod.string().optional(),
    externalImpact: zod.string().optional(),
    cwd: zod.string().optional(),
    prompt: zod.string().optional(),
    planText: zod.string().optional(),
    messageText: zod.string().optional(),
    commands: zod.array(zod.object({
      command: zod.string(),
      exitCode: zod.number().nullable(),
      output: zod.string(),
    })).optional(),
    fileChanges: zod.number().optional(),
    inputTokens: zod.number().optional(),
    outputTokens: zod.number().optional(),
    finalAnswer: zod.string().optional(),
    errorMessage: zod.string().optional(),
    connection: zod.object({
      authType: zod.string(),
      planType: zod.string().nullable(),
    }).optional(),
    startedAt: zod.number(),
  })) as ZodType<CodexProjection>
  ctx.inject(['sessionProjections'], (projectionCtx) => {
    projectionCtx.sessionProjections.register<'codex', CodexProjection>({
      key: 'codex',
      schema: codexProjectionSchema,
      init: () => [],
      apply: (state, event) => {
        if (event.type !== 'codex/run') return state
        const runs = new Map(state.map(run => [run.threadId, run]))
        runs.set(event.data.threadId, event.data)
        return codexProjectionView(runs)
      },
      view: state => state,
      stateVersion: 1,
    })
  })

  // Human-facing mode switch: /codex-mode [off|ask|auto-read-only].
  ctx.commands.register({
    name: 'codex-mode',
    description: 'set or view the Codex collaboration mode for this session',
    input: { hint: '[off|ask|auto-read-only]' },
    handler: (invocation: CommandInvocation): CommandResult => {
      const current = foldCodexMode(invocation.agent.session.events, defaultMode)
      const input = invocation.rawInput.trim()
      if (input.length === 0) {
        return { kind: 'success', text: `Codex collaboration mode: ${current}. Modes: off, ask (default), auto-read-only.` }
      }
      const next = input.toLowerCase() as CodexCollaborationMode
      if (!CODEX_COLLABORATION_MODES.includes(next)) {
        return { kind: 'error', text: `Unknown mode ${JSON.stringify(input)}. Modes: off, ask, auto-read-only.` }
      }
      invocation.agent.session.append('codex/mode', { kind: 'codex/mode', version: 1, mode: next })
      return { kind: 'success', text: `Codex collaboration mode set to ${next}.` }
    },
  })

  /** Resolve this call's session workspace cwd, or reject a model-supplied non-absolute one. */
  function sessionCwd(exec: ToolExecution): string {
    const headerCwd = exec.agent?.session.header.cwd
    if (headerCwd === undefined || headerCwd.length === 0) {
      throw new Error('codex: the calling session has no workspace cwd')
    }
    return headerCwd
  }

  /** Rebuild the delegation statement from server-side facts plus model args. */
  function buildDelegation(args: DelegateArgs, exec: ToolExecution): CodexDelegationRequest {
    const role = args.role as CodexRole
    const writeOwner = args.write_owner as CodexWriteOwner
    let permissionMode = args.permission_mode as CodexPermissionMode
    // Server-side enforcement, never model trust: only a codex write owner may
    // write, and read-only roles never may.
    if (writeOwner !== 'codex') permissionMode = 'read-only'
    if ((role === 'analysis' || role === 'review')) permissionMode = 'read-only'
    const base = sessionCwd(exec)
    const cwd = args.cwd === undefined
      ? base
      : (isAbsolute(args.cwd) ? args.cwd : resolve(base, args.cwd))
    const scope = args.scope === undefined
      ? [cwd]
      : args.scope.map(entry => isAbsolute(entry) ? entry : resolve(cwd, entry))
    return {
      reason: args.reason,
      role,
      writeOwner,
      cwd,
      scope,
      expectedOutput: args.expected_output,
      permissionMode,
      externalImpact: args.external_impact as CodexExternalImpact,
      prompt: args.prompt,
    }
  }

  /** Answer one server-initiated approval request through the shared channel. */
  async function approve(
    request: CodexApprovalRequest,
    exec: ToolExecution,
  ): Promise<CodexApprovalDecision> {
    if (exec.agent === undefined) return 'decline'
    const reason = describeApproval(request)
    const outcome = await ctx.approval.request({
      agent: exec.agent,
      toolName: 'codex_delegate',
      reason,
      signal: exec.signal,
    })
    switch (outcome) {
      case 'allowed-once': return 'accept'
      case 'cancelled': return 'cancel'
      case 'rejected':
      case 'unavailable':
      default: return 'decline'
    }
  }

  /**
   * Collect a run's events and terminal into the model-visible text result,
   * while throttled `codex/run` snapshots keep the collaboration view live.
   * The terminal snapshot is authoritative and always appended.
   */
  async function collectRun(
    run: CodexRunHandle,
    exec: ToolExecution,
    tool: 'codex_delegate' | 'codex_continue',
    mode: CodexCollaborationMode,
    delegation: CodexDelegationRequest,
  ): Promise<{ text: string; failed: boolean }> {
    const parts: string[] = []
    let budget = eventBudget
    const append = (text: string): void => {
      if (budget <= 0) return
      budget -= text.length
      parts.push(text)
    }
    let tokenLine = ''
    const session = exec.agent?.session
    let planText = ''
    let messageText = ''
    const commands: CodexRunCommand[] = []
    let fileChanges = 0
    let inputTokens = 0
    let outputTokens = 0
    const startedAt = Date.now()
    let lastSnapshotAt = 0
    const account = await ctx.codex.account(exec.signal).catch(() => undefined)
    const snapshot = (status: CodexRunSnapshot['status'], extra: Partial<CodexRunSnapshot> = {}): void => {
      if (session === undefined) return
      session.append('codex/run', {
        kind: 'codex/run',
        version: 1,
        threadId: run.threadId,
        tool,
        status,
        mode,
        role: delegation.role,
        writeOwner: delegation.writeOwner,
        permissionMode: delegation.permissionMode,
        externalImpact: delegation.externalImpact,
        cwd: delegation.cwd,
        prompt: delegation.prompt,
        ...planText.length === 0 ? {} : { planText },
        ...messageText.length === 0 ? {} : { messageText },
        ...commands.length === 0 ? {} : { commands },
        ...fileChanges === 0 ? {} : { fileChanges },
        ...inputTokens === 0 && outputTokens === 0 ? {} : { inputTokens, outputTokens },
        ...account === undefined ? {} : { connection: { authType: account.authType, planType: account.planType } },
        startedAt,
        ...extra,
      })
    }
    const throttled = (): void => {
      const now = Date.now()
      if (now - lastSnapshotAt < 1000) return
      lastSnapshotAt = now
      snapshot('running')
    }
    const consumed = async (): Promise<void> => {
      for await (const event of run.events) {
        switch (event.kind) {
          case 'plan-delta':
            planText += event.text
            append(event.text)
            throttled()
            break
          case 'agent-message-delta':
            messageText += event.text
            append(event.text)
            throttled()
            break
          case 'command-completed':
            commands.push({ command: event.command, exitCode: event.exitCode, output: event.output.slice(0, 2000) })
            append(`- \`${event.command}\` (exit ${event.exitCode === null ? 'null' : event.exitCode})${event.output.length > 0 ? `: ${event.output.slice(0, 300)}` : ''}\n`)
            throttled()
            break
          case 'command-delta':
            break
          case 'file-change-completed':
            fileChanges += 1
            append(`[file change] ${event.summary}\n`)
            throttled()
            break
          case 'token-usage':
            inputTokens = event.inputTokens
            outputTokens = event.outputTokens
            tokenLine = `tokens: ${event.inputTokens} in / ${event.outputTokens} out`
            break
          case 'approval':
            append(`[approval requested: ${describeApproval(event.request)}]\n`)
            break
          case 'status':
          case 'warning':
            break
        }
      }
    }
    // Consume the event stream to its end; the terminal promise is the
    // authoritative fact and settles the queue via the provider.
    await Promise.all([consumed(), run.terminal])
    if (exec.signal.aborted) {
      const error = new HarnessError('tool call aborted', TOOL_ABORTED)
      error.name = 'AbortError'
      throw error
    }
    const terminal = await run.terminal
    if (terminal.status === 'completed') {
      snapshot('completed', {
        ...terminal.finalAnswer === undefined ? {} : { finalAnswer: terminal.finalAnswer },
        ...terminal.tokens === undefined ? {} : { inputTokens: terminal.tokens.input, outputTokens: terminal.tokens.output },
      })
      const body = parts.join('').trim()
      const answer = terminal.finalAnswer ?? ''
      const tokenSuffix = tokenLine.length > 0 ? `\n\n${tokenLine}` : ''
      return {
        text: [
          body.length > 0 ? body : '',
          terminal.finalAnswer !== undefined ? answer : '',
        ].filter(part => part.length > 0).join('\n\n') + tokenSuffix,
        failed: false,
      }
    }
    snapshot(terminal.status === 'interrupted' ? 'interrupted' : 'failed', {
      ...terminal.errorMessage === undefined ? {} : { errorMessage: terminal.errorMessage },
      ...terminal.tokens === undefined ? {} : { inputTokens: terminal.tokens.input, outputTokens: terminal.tokens.output },
    })
    return {
      text: `Codex turn ended ${terminal.status}${terminal.errorMessage !== undefined ? `: ${terminal.errorMessage}` : ''}`,
      failed: terminal.status === 'failed',
    }
  }

  /** Bind one thread to this session and render the delegate result. */
  function bindAndRender(
    sessionId: string,
    delegation: CodexDelegationRequest,
    run: CodexRunHandle,
    text: string,
    failed: boolean,
  ): string {
    bindings.set(sessionId, { threadId: run.threadId, last: delegation })
    const head = `Codex run started on thread ${run.threadId} (role ${delegation.role}, writeOwner ${delegation.writeOwner}, ${delegation.permissionMode}, externalImpact ${delegation.externalImpact})`
    if (failed) return `${head}\n\n${text}`
    return `${head}\n\n${text}`
  }

  ctx.tools.register(defineTool({
    name: 'codex_delegate',
    description: 'Delegate one task to Codex and run it to completion. '
      + 'The provider enforces the stated write ownership: write_owner must be "codex" for workspace-write; '
      + 'analysis and review roles are always read-only. cwd defaults to the session workspace. '
      + 'The returned thread id binds to this session for codex_continue. '
      + 'Commands, file changes, and network access inside the Codex turn require user approval and stop without it.',
    parameters: {
      reason: { type: 'string', required: true, description: 'Why another model is needed for this task.' },
      role: { type: 'string', required: true, enum: [...ROLES], description: 'The delegation role: analysis, review, or implementation.' },
      write_owner: { type: 'string', required: true, enum: [...WRITE_OWNERS], description: 'Which collaborator may modify the workspace: deepseek, codex, or none.' },
      permission_mode: { type: 'string', required: true, enum: [...PERMISSION_MODES], description: 'Requested Codex-side sandbox mode.' },
      external_impact: { type: 'string', required: true, enum: [...EXTERNAL_IMPACTS], description: 'External-effect classification: none, network, paid, publish, send, upload, delete, or deploy.' },
      cwd: { type: 'string', description: 'Working directory. Defaults to the session workspace; a relative path resolves against it.' },
      scope: { type: 'array', items: { type: 'string' }, description: 'Paths the delegation may read or modify. Defaults to [cwd].' },
      expected_output: { type: 'string', required: true, description: 'What Codex must return, described concretely.' },
      prompt: { type: 'string', required: true, description: 'The task text for Codex.' },
      thread_id: { type: 'string', description: 'Optional existing Codex thread id to continue instead of starting a new thread.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args: DelegateArgs, exec) {
      if (exec.agent === undefined) throw new Error('codex: a session-scoped agent is required')
      const mode = sessionMode(exec)
      if (mode === 'off') {
        throw new Error('codex: Codex collaboration is off for this session; use /codex-mode ask or /codex-mode auto-read-only to enable it')
      }
      const delegation = buildDelegation(args, exec)
      // Mode gate, server-side: ask always confirms; auto-read-only admits
      // only read-only delegations without confirmation, while writes still
      // require the user's explicit approval (never model courtesy).
      if (mode === 'ask') {
        if (!await confirmDelegation(delegation, exec)) {
          throw new Error('codex: delegation was not confirmed')
        }
      } else if (delegation.permissionMode !== 'read-only') {
        if (!await confirmDelegation(delegation, exec)) {
          throw new Error('codex: write delegation was not confirmed')
        }
      }
      checkBudget(exec)
      const run = await ctx.codex.delegate(delegation, {
        ...args.thread_id !== undefined ? { threadId: args.thread_id as CodexThreadId } : {},
        signal: exec.signal,
        approvalHandler: request => approve(request, exec),
      })
      const collected = await collectRun(run, exec, 'codex_delegate', mode, delegation)
      accumulateTokens(exec, run)
      return bindAndRender(exec.agent.session.id, delegation, run, collected.text, collected.failed)
    },
    presentCall: (args: DelegateArgs): GenericCallView => ({
      card: 'generic',
      title: args.prompt,
      kind: 'execute',
      rawInput: args.prompt,
      content: [{ type: 'text', text: args.reason }],
    }),
    presentResult: (_args: unknown, result: ToolResult): ToolResultView | undefined => {
      const block = result.content.length === 1 ? result.content[0] : undefined
      if (block === undefined || block.type !== 'text') return undefined
      return { card: 'generic', content: [{ type: 'text', text: `\`\`\`text\n${block.text.replace(/\n+$/, '')}\n\`\`\`` }] }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'codex_continue',
    description: 'Continue the Codex thread bound to this session (or an explicit thread id) with a new prompt. '
      + 'Reuses the last delegation\'s role, write ownership, and permission mode.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'The follow-up task text for Codex.' },
      thread_id: { type: 'string', description: 'Optional explicit thread id; defaults to this session\'s bound thread.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args: ContinueArgs, exec) {
      if (exec.agent === undefined) throw new Error('codex: a session-scoped agent is required')
      const mode = sessionMode(exec)
      if (mode === 'off') {
        throw new Error('codex: Codex collaboration is off for this session; use /codex-mode ask or /codex-mode auto-read-only to enable it')
      }
      const binding = bindings.get(exec.agent.session.id)
      const threadId = args.thread_id !== undefined
        ? args.thread_id as CodexThreadId
        : binding?.threadId
      if (threadId === undefined) {
        throw new Error('codex: no Codex thread is bound to this session; call codex_delegate first')
      }
      const delegation: CodexDelegationRequest = {
        ...(binding?.last ?? {
          reason: 'continue the bound Codex thread',
          role: 'analysis',
          writeOwner: 'none',
          cwd: sessionCwd(exec),
          scope: [sessionCwd(exec)],
          permissionMode: 'read-only',
          externalImpact: 'none',
        } satisfies Omit<CodexDelegationRequest, 'prompt' | 'expectedOutput'>),
        prompt: args.prompt,
        expectedOutput: args.prompt,
      }
      if (mode === 'ask') {
        if (!await confirmDelegation(delegation, exec)) {
          throw new Error('codex: continuation was not confirmed')
        }
      } else if (delegation.permissionMode !== 'read-only') {
        if (!await confirmDelegation(delegation, exec)) {
          throw new Error('codex: write continuation was not confirmed')
        }
      }
      checkBudget(exec)
      const run = await ctx.codex.delegate(delegation, {
        threadId,
        signal: exec.signal,
        approvalHandler: request => approve(request, exec),
      })
      const collected = await collectRun(run, exec, 'codex_continue', mode, delegation)
      accumulateTokens(exec, run)
      return bindAndRender(exec.agent.session.id, delegation, run, collected.text, collected.failed)
    },
    presentCall: (args: ContinueArgs): GenericCallView => ({
      card: 'generic',
      title: args.prompt,
      kind: 'execute',
      rawInput: args.prompt,
      content: [{ type: 'text', text: 'continue Codex thread' }],
    }),
    presentResult: (_args: unknown, result: ToolResult): ToolResultView | undefined => {
      const block = result.content.length === 1 ? result.content[0] : undefined
      if (block === undefined || block.type !== 'text') return undefined
      return { card: 'generic', content: [{ type: 'text', text: `\`\`\`text\n${block.text.replace(/\n+$/, '')}\n\`\`\`` }] }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'codex_interrupt',
    description: 'Stop the active Codex turn on this session\'s bound thread (or an explicit thread id). Idempotent.',
    parameters: {
      thread_id: { type: 'string', description: 'Optional explicit thread id; defaults to this session\'s bound thread.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args: InterruptArgs, exec) {
      if (exec.agent === undefined) throw new Error('codex: a session-scoped agent is required')
      const binding = bindings.get(exec.agent.session.id)
      const threadId = args.thread_id !== undefined
        ? args.thread_id as CodexThreadId
        : binding?.threadId
      if (threadId === undefined) {
        throw new Error('codex: no Codex thread is bound to this session')
      }
      await ctx.codex.interrupt(threadId)
      return `interrupt requested for Codex thread ${threadId}`
    },
    presentCall: (args: InterruptArgs): GenericCallView => ({
      card: 'generic',
      title: 'Interrupt Codex turn',
      kind: 'execute',
      rawInput: args.thread_id ?? '',
      content: [{ type: 'text', text: 'stop the active Codex turn' }],
    }),
    presentResult: (_args: unknown, result: ToolResult): ToolResultView | undefined => {
      const block = result.content.length === 1 ? result.content[0] : undefined
      if (block === undefined || block.type !== 'text') return undefined
      return { card: 'generic', content: [{ type: 'text', text: `\`\`\`text\n${block.text.replace(/\n+$/, '')}\n\`\`\`` }] }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'codex_status',
    description: 'Read desensitized Codex status: connection, account type and plan, rate-limit usage, '
      + 'active runs, and this session\'s bound thread.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(_args: Record<string, never>, exec) {
      const account = await ctx.codex.account(exec.signal)
      const live = ctx.codex.status()
      const bound = exec.agent === undefined ? undefined : bindings.get(exec.agent.session.id)
      const lines = [
        `connected: ${live.connected}`,
        `auth: ${account.authType}${account.planType === null ? '' : ` (${account.planType})`}`,
        `rateLimitUsedPercent: ${account.rateLimitUsedPercent === null ? 'unknown' : String(account.rateLimitUsedPercent)}`,
        `activeRuns: ${live.activeRuns}`,
        `boundThread: ${bound === undefined ? 'none' : bound.threadId}`,
      ]
      return lines.join('\n')
    },
    presentCall: (): GenericCallView => ({
      card: 'generic',
      title: 'Codex status',
      kind: 'read',
      rawInput: '',
      content: [{ type: 'text', text: 'read Codex connection and account status' }],
    }),
    presentResult: (_args: unknown, result: ToolResult): ToolResultView | undefined => {
      const block = result.content.length === 1 ? result.content[0] : undefined
      if (block === undefined || block.type !== 'text') return undefined
      return { card: 'generic', content: [{ type: 'text', text: `\`\`\`text\n${block.text.replace(/\n+$/, '')}\n\`\`\`` }] }
    },
  }))
}

/** One-line human-readable approval description for the shared channel. */
function describeApproval(request: CodexApprovalRequest): string {
  switch (request.kind) {
    case 'command':
      return `Codex wants to run a command${request.command !== undefined ? `: ${request.command}` : ''}${request.cwd !== undefined ? ` in ${request.cwd}` : ''}`
    case 'fileChange':
      return 'Codex wants to change files'
    case 'permissions':
      return 'Codex wants extended permissions'
    case 'network':
      return `Codex wants network access${request.host !== undefined ? ` to ${request.protocol ?? ''}://${request.host}` : ''}`
    case 'unknown':
      return 'Codex wants an unclassified action approved'
    default:
      return 'Codex wants an action approved'
  }
}
