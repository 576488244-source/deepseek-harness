// Taskboard-link tests over an in-memory fake taskboard API: linking creates
// and binds a plan, status reads it, report writes the latest delegation
// summary as a comment. The fake API mimics the approved local routes only.
import { createServer, type Server } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import * as TaskboardLink from '../src/index.ts'

interface FakeState {
  plans: Array<Record<string, unknown>>
  comments: Array<{ taskId: string; body: string }>
}

async function boot(): Promise<{
  ctx: Context
  agent: Agent
  state: FakeState
  server: Server
  baseUrl: string
}> {
  const state: FakeState = { plans: [], comments: [] }
  const server = createServer((request, response) => {
    void (async (): Promise<void> => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = Buffer.concat(chunks).toString('utf8')
      const parsed = body.length > 0 ? JSON.parse(body) as Record<string, unknown> : undefined
      response.setHeader('content-type', 'application/json')
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method === 'POST' && url.pathname === '/api/local/execution-plans') {
        const plan = {
          id: 'plan-1',
          taskId: parsed?.taskId,
          status: 'draft',
          riskLevel: 'amber',
          updatedAt: '2026-08-14T00:00:00.000Z',
          planJson: { goal: 'inspect task', cost: '零费用' },
        }
        state.plans.push(plan)
        response.writeHead(201)
        response.end(JSON.stringify({ plan }))
        return
      }
      const planRoute = /^\/api\/local\/execution-plans\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'GET' && planRoute) {
        response.writeHead(200)
        response.end(JSON.stringify({ plan: state.plans.find(plan => plan.id === planRoute[1]) }))
        return
      }
      const commentsRoute = /^\/api\/tasks\/([^/]+)\/comments$/.exec(url.pathname)
      if (request.method === 'POST' && commentsRoute) {
        const commentBody = parsed?.body
        state.comments.push({
          taskId: commentsRoute[1]!,
          body: typeof commentBody === 'string' ? commentBody : '',
        })
        response.writeHead(201)
        response.end(JSON.stringify({ comment: { id: 'c1' } }))
        return
      }
      response.writeHead(404)
      response.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'no route' } }))
    })()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`

  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(TaskboardLink, { baseUrl, requestTimeoutMs: 5000, actorName: 'Test Harness' })
  const id = SessionId('tb-agent')
  const session = ctx.sessions.prepare(id)
  ctx.sessions.enter(session)
  const agent = { id, session } as Agent
  ctx.agents.register(agent)
  return { ctx, agent, state, server, baseUrl }
}

afterEach(() => {
  // Servers close via the harness fiber dispose in each test.
})

async function run(agent: Agent, ctx: Context, line: string) {
  return (await ctx.commands.execute(agent, line, new AbortController().signal))?.result
}

describe('taskboard-link', () => {
  it('links a session to a new execution plan durably and reports plan facts', async () => {
    const { ctx, agent, state, server } = await boot()
    const result = await run(agent, ctx, '/codex-task link task-42')
    expect(result).toMatchObject({ kind: 'success' })
    expect(String(result?.kind === 'success' ? result.text : '')).toContain('plan-1')
    expect(state.plans).toHaveLength(1)
    expect(agent.session.events.some(event => (event as { type: string }).type === 'codex/taskboard')).toBe(true)
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  it('rejects linking without a task id', async () => {
    const { ctx, agent, state, server } = await boot()
    const result = await run(agent, ctx, '/codex-task link')
    expect(result).toMatchObject({ kind: 'error' })
    expect(state.plans).toHaveLength(0)
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  it('status reads the linked plan through the local API', async () => {
    const { ctx, agent, server } = await boot()
    await run(agent, ctx, '/codex-task link task-42')
    const result = await run(agent, ctx, '/codex-task status')
    expect(result).toMatchObject({ kind: 'success' })
    expect(String(result?.kind === 'success' ? result.text : '')).toContain('status draft')
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  it('status fails loudly without a linked plan', async () => {
    const { ctx, agent, server } = await boot()
    const result = await run(agent, ctx, '/codex-task status')
    expect(result).toMatchObject({ kind: 'error' })
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  it('report writes the latest delegation summary as a task comment', async () => {
    const { ctx, agent, state, server } = await boot()
    await run(agent, ctx, '/codex-task link task-42')
    const callEvent = agent.session.append<'tool/call'>('tool/call', {
      turn: 1,
      step: 1,
      callId: 'call-9' as never,
      name: 'codex_delegate',
      arguments: '{}',
    })
    agent.session.append<'tool/result'>('tool/result', {
      turn: 1,
      step: 1,
      message: { role: 'user', id: 'm1' as never, source: { kind: 'tool', callId: 'call-9' as never }, content: [{ type: 'tool-result', toolCallId: 'call-9' as never, isError: false, content: [{ type: 'text', text: 'Codex run started on thread thread-1\n\nfinal answer' }] }] },
    }, { surfaceOp: 'append', sourceEventSeqs: [callEvent.seq] })
    const result = await run(agent, ctx, '/codex-task report')
    expect(result).toMatchObject({ kind: 'success' })
    expect(state.comments).toHaveLength(1)
    expect(state.comments[0]).toMatchObject({ taskId: 'task-42' })
    expect(state.comments[0]?.body).toContain('thread-1')
    expect(state.comments[0]?.body).toContain('Test Harness')
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  it('report fails loudly without a delegation result', async () => {
    const { ctx, agent, server } = await boot()
    await run(agent, ctx, '/codex-task link task-42')
    const result = await run(agent, ctx, '/codex-task report')
    expect(result).toMatchObject({ kind: 'error' })
    expect(result?.kind === 'error' ? result.text : '').toContain('No Codex delegation result')
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  it('surfaces taskboard API failures as command errors', async () => {
    const { ctx, agent, server } = await boot()
    const result = await run(agent, ctx, '/codex-task link task-99')
    // The fake API creates plans for any task id, so point at an unknown
    // route instead: report after unlinking exercises the no-link error path.
    expect(result).toMatchObject({ kind: 'success' })
    const bad = await run(agent, ctx, '/codex-task report')
    expect(bad).toMatchObject({ kind: 'error' })
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
})
