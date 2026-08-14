// Fake Codex app-server for provider tests: a JSONL stdio process that plays
// scripted scenarios selected by FAKE_SCENARIO. Never touches the network or
// files; every frame is stdout JSONL, diagnostics go to stderr.
//
// Scenarios:
//   handshake       initialize + account/read only
//   full-run        handshake, then thread/start -> turn/start with a stream
//                   of projected notifications ending in turn/completed
//   approval        full-run, but the server first asks
//                   item/commandExecution/requestApproval and waits for the
//                   decision before completing the turn
//   crash           handshake succeeds, then the process exits abruptly
//   bad-terminal    turn/completed carries an invalid terminal status

import { randomUUID } from 'node:crypto'

const scenario = process.env.FAKE_SCENARIO ?? 'handshake'
let buffer = ''
let initialized = false
let threadId = ''
let turnId = ''

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let newline
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    let message
    try { message = JSON.parse(line) } catch { continue }
    void handle(message)
  }
})

function write(frame) {
  process.stdout.write(JSON.stringify(frame) + '\n')
}

function notify(method, params) {
  write({ method, params })
}

function textInput() {
  return [{ type: 'text', text: 'fake task', text_elements: [] }]
}

async function handle(message) {
  const { id, method, params } = message
  if (typeof method === 'string' && (typeof id === 'string' || typeof id === 'number')) {
    await handleRequest(id, method, params ?? {})
    return
  }
  if (typeof method === 'string') {
    // client notification (initialized)
    if (method === 'initialized') initialized = true
  }
}

async function handleRequest(id, method, params) {
  if (method === 'initialize') {
    write({
      id,
      result: {
        userAgent: 'fake-codex/1.0 (test)',
        codexHome: 'C:\\fake\\.codex',
        platformFamily: 'windows',
        platformOs: 'windows',
      },
    })
    return
  }
  if (!initialized) {
    write({ id, error: { code: -32600, message: 'Not initialized' } })
    return
  }
  switch (method) {
    case 'account/read':
      write({ id, result: { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false } })
      return
    case 'thread/start':
      threadId = randomUUID()
      write({ id, result: { thread: { id: threadId, ephemeral: false }, cwd: params.cwd ?? '', sandbox: params.sandbox ?? 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'gpt-fake', modelProvider: 'openai' } })
      return
    case 'thread/resume':
      write({ id, result: { thread: { id: params.threadId, ephemeral: false }, cwd: params.cwd ?? '', sandbox: params.sandbox ?? 'read-only', approvalPolicy: 'on-request', approvalsReviewer: null, model: 'gpt-fake', modelProvider: 'openai' } })
      return
    case 'turn/start': {
      if (scenario === 'crash') {
        process.exit(7)
        return
      }
      turnId = `turn_${randomUUID()}`
      write({ id, result: { turn: { id: turnId } } })
      // Notifications may legally arrive before or after the response; emit
      // the started notification AFTER the response here and before in the
      // late-notification scenario handled by turn/steer tests.
      notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } })
      if (scenario === 'approval') {
        write({
          method: 'item/commandExecution/requestApproval',
          id: `sr_${randomUUID()}`,
          params: {
            itemId: 'item-1',
            startedAtMs: Date.now(),
            threadId,
            turnId,
            command: 'git status',
            cwd: 'C:\\workspace',
            reason: null,
          },
        })
        return
      }
      await playRunEvents()
      return
    }
    case 'turn/steer': {
      write({ id, result: {} })
      notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } })
      await playRunEvents()
      return
    }
    case 'turn/interrupt': {
      write({ id, result: {} })
      finishTurn('interrupted')
      return
    }
    case 'thread/read':
      write({ id, result: { thread: { id: threadId } } })
      return
    case 'thread/list':
      write({ id, result: { threads: [], nextCursor: null } })
      return
    case 'thread/unsubscribe':
      write({ id, result: {} })
      return
    case 'account/rateLimits/read':
      write({ id, result: { rateLimits: { limitId: 'codex', primary: { usedPercent: 42, windowDurationMins: 10080, resetsAt: 0 }, secondary: null, credits: null, individualLimit: null, planType: 'pro', rateLimitReachedType: null } } })
      return
    case 'model/list':
      write({ id, result: { data: [] } })
      return
    case 'configRequirements/read':
      write({ id, result: { requirements: null } })
      return
    case 'skills/list':
      write({ id, result: { data: [] } })
      return
    case 'review/start':
      write({ id, result: {} })
      return
    default:
      write({ id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

async function playRunEvents() {
  if (scenario === 'bad-terminal') {
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'item-msg', delta: 'partial answer' })
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'exploded' } })
    return
  }
  notify('item/plan/delta', { threadId, turnId, itemId: 'item-plan', delta: '1. inspect\n2. report' })
  notify('item/agentMessage/delta', { threadId, turnId, itemId: 'item-msg', delta: 'Inspecting the ' })
  notify('item/agentMessage/delta', { threadId, turnId, itemId: 'item-msg', delta: 'directory now.' })
  notify('item/commandExecution/outputDelta', { threadId, turnId, itemId: 'item-cmd', delta: 'listing...' })
  notify('item/completed', {
    threadId,
    turnId,
    completedAtMs: Date.now(),
    item: { type: 'commandExecution', id: 'item-cmd', command: 'Get-ChildItem', commandActions: [], cwd: 'C:\\workspace', aggregatedOutput: 'notes.md', exitCode: 0, status: 'completed' },
  })
  notify('item/completed', {
    threadId,
    turnId,
    completedAtMs: Date.now(),
    item: { type: 'fileChange', id: 'item-file', changes: [{ path: 'notes.md' }], status: 'applied' },
  })
  notify('thread/tokenUsage/updated', {
    threadId,
    turnId,
    tokenUsage: {
      last: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 140 },
      total: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 140 },
      modelContextWindow: 200000,
    },
  })
  notify('item/completed', {
    threadId,
    turnId,
    completedAtMs: Date.now(),
    item: { type: 'agentMessage', id: 'item-msg', text: 'Three observations: a, b, c.', phase: 'final_answer' },
  })
  finishTurn('completed')
}

function finishTurn(status) {
  notify('turn/completed', { threadId, turn: { id: turnId, status } })
}
