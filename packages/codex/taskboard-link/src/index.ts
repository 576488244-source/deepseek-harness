/**
 * Taskboard linkage for the Codex collaboration seam: `/codex-task` commands
 * that bind a session to a taskboard execution plan through the approved
 * loopback-only local API and write the collaboration summary back as a task
 * comment. Never touches taskboard's SQLite; never starts a taskboard-side
 * Codex thread (confirmation stays a taskboard-side human action).
 * @module @deepseek-ai/dsh-taskboard-link
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-session'
import { foldTaskboardLink } from './types.ts'
import type { CodexTaskboardLink, TaskboardPlan } from './types.ts'

export const name = 'taskboard-link'
export const inject = ['commands']

/** Runtime configuration schema for the taskboard-link plugin. */
export interface Config {
  /** Taskboard local API base URL (loopback). */
  baseUrl?: string
  /** Per-request timeout in milliseconds. */
  requestTimeoutMs?: number
  /** User-facing actor identity stamped on taskboard comments. */
  actorName?: string
}

/** Schemastery configuration for the taskboard-link plugin. */
export const Config: z<Config> = z.object({
  baseUrl: z.string(),
  requestTimeoutMs: z.number(),
  actorName: z.string(),
})

/** Local-API error response body shape. */
interface ApiErrorBody {
  readonly error?: { readonly code?: string; readonly message?: string }
}

/** One JSON request to the taskboard local API, with a bounded timeout. */
async function requestJson(
  baseUrl: string,
  path: string,
  init: { method: 'GET' | 'POST' },
  body: unknown,
  requestTimeoutMs: number,
): Promise<unknown> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method,
    ...body === undefined ? {} : {
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
    },
    signal: AbortSignal.timeout(requestTimeoutMs),
  })
  const text = await response.text()
  let parsed: unknown = undefined
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text)
    } catch (_invalidJson) {
      parsed = undefined
    }
  }
  if (!response.ok) {
    const error = parsed as ApiErrorBody | undefined
    throw new Error(`taskboard-link: ${path} failed (${response.status})${error?.error === undefined ? '' : `: ${error.error.message}`}`)
  }
  return parsed
}

/** Fold the latest linked plan from the invocation's session, when present. */
function linkOf(invocation: CommandInvocation): CodexTaskboardLink | undefined {
  return foldTaskboardLink(invocation.agent.session.events)
}

const USAGE = 'Usage: /codex-task [link <taskId>|status|report]'

export function apply(ctx: Context, config: Config = {}): void {
  const resolved = Config(config)
  const baseUrl = (resolved.baseUrl ?? 'http://127.0.0.1:47823').replace(/\/+$/, '')
  const timeoutMs = resolved.requestTimeoutMs !== undefined && resolved.requestTimeoutMs > 0
    ? resolved.requestTimeoutMs
    : 10000
  const actorName = resolved.actorName ?? 'DeepSeek Harness'

  async function run(invocation: CommandInvocation): Promise<CommandResult> {
    const input = invocation.rawInput.trim()
    const linkMatch = /^link(?:\s+(\S+))?$/.exec(input)
    if (linkMatch) {
      const taskId = linkMatch[1]?.trim()
      if (taskId === undefined || taskId.length === 0) {
        return { kind: 'error', text: `Linking requires a task id.\n${USAGE}` }
      }
      const created = await requestJson(baseUrl, '/api/local/execution-plans', { method: 'POST' }, { taskId }, timeoutMs) as { plan?: TaskboardPlan }
      const plan = created.plan
      if (plan === undefined || typeof plan.id !== 'string' || typeof plan.updatedAt !== 'string') {
        throw new Error('taskboard-link: execution-plan response missing plan facts')
      }
      const link: CodexTaskboardLink = {
        kind: 'codex/taskboard',
        version: 1,
        taskId: plan.taskId,
        planId: plan.id,
        planUpdatedAt: plan.updatedAt,
      }
      invocation.agent.session.append('codex/taskboard', link)
      return {
        kind: 'success',
        text: [
          `Taskboard plan linked: task ${plan.taskId}, plan ${plan.id}.`,
          `Status: ${plan.status}; risk: ${plan.riskLevel}.`,
          ...plan.planJson?.goal === undefined ? [] : [`Goal: ${plan.planJson.goal}`],
          ...plan.planJson?.cost === undefined ? [] : [`Cost: ${plan.planJson.cost}`],
          'Confirmation and acceptance stay taskboard-side actions; /codex-task report writes the collaboration summary back as a comment.',
        ].join('\n'),
      }
    }
    if (input === 'status') {
      const link = linkOf(invocation)
      if (link === undefined) return { kind: 'error', text: `No taskboard plan is linked to this session.\n${USAGE}` }
      const read = await requestJson(baseUrl, `/api/local/execution-plans/${encodeURIComponent(link.planId)}`, { method: 'GET' }, undefined, timeoutMs) as { plan?: TaskboardPlan }
      const plan = read.plan
      if (plan === undefined) throw new Error('taskboard-link: execution-plan response missing plan facts')
      return { kind: 'success', text: `Taskboard plan ${plan.id} (task ${plan.taskId}): status ${plan.status}, risk ${plan.riskLevel}, updatedAt ${plan.updatedAt}.` }
    }
    if (input === 'report') {
      const link = linkOf(invocation)
      if (link === undefined) return { kind: 'error', text: `No taskboard plan is linked to this session.\n${USAGE}` }
      const summary = latestDelegationSummary(invocation)
      if (summary === undefined) {
        return { kind: 'error', text: 'No Codex delegation result exists in this session yet; run codex_delegate first.' }
      }
      const body = [
        `DeepSeek × Codex 协作摘要（${actorName}）`,
        '',
        summary,
      ].join('\n')
      await requestJson(
        baseUrl,
        `/api/tasks/${encodeURIComponent(link.taskId)}/comments`,
        { method: 'POST' },
        { body },
        timeoutMs,
      )
      return { kind: 'success', text: `Collaboration summary written to taskboard task ${link.taskId}.` }
    }
    return { kind: 'error', text: USAGE }
  }

  ctx.commands.register({
    name: 'codex-task',
    description: 'link this session to a taskboard execution plan and write collaboration summaries back',
    input: { hint: '[link <taskId>|status|report]' },
    handler: async (invocation) => {
      try {
        return await run(invocation)
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

/** Extract the latest codex_delegate/continue result text from the session log. */
function latestDelegationSummary(invocation: CommandInvocation): string | undefined {
  const names = new Map<string, string>()
  for (const event of invocation.agent.session.events) {
    if (event.type === 'tool/call') {
      const data = event.data as { callId?: string; name?: string }
      if (data.callId !== undefined && data.name !== undefined) names.set(data.callId, data.name)
    }
  }
  let latest: string | undefined
  for (const event of invocation.agent.session.events) {
    if (event.type !== 'tool/result') continue
    const data = event.data as {
      message?: {
        source?: { callId?: string }
        content?: readonly { content?: readonly { type?: string; text?: string }[] }[]
      }
    }
    const callId = data.message?.source?.callId
    if (callId === undefined) continue
    const name = names.get(callId)
    if (name !== 'codex_delegate' && name !== 'codex_continue') continue
    const text = (data.message?.content ?? [])
      .flatMap(block => block.content ?? [])
      .filter(item => item.type === 'text')
      .map(item => item.text ?? '')
      .join('')
    if (text.trim().length > 0) latest = text.trim()
  }
  return latest === undefined ? undefined : latest.slice(0, 100_000)
}
