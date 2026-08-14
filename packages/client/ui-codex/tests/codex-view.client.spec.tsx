// @vitest-environment jsdom
// CodexCollaborationView behavior: the delegation records derived from the
// chat projection's tool-call blocks — running, completed, and failed cards
// with the logged fields — driven purely through props, no wire.

import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-runtime/client'
import type { CodexProjection, CodexRunSnapshot } from '@deepseek-ai/dsh-codex/client'
import { CodexCollaborationView } from '../src/client/CodexCollaborationView.tsx'
import { zh } from '../src/client/locales.ts'

const t = makeTranslate(zh, commonZh)

type ViewProps = ComponentProps<typeof CodexCollaborationView>

afterEach(cleanup)

function runningBlock(over: Partial<Extract<ToolCallBlock, { kind: 'tool-result' }>> = {}): ToolCallBlock {
  return {
    kind: 'tool-result',
    seq: 1,
    time: 1000,
    callId: 'call-1',
    call: {
      name: 'codex_delegate',
      argsRaw: JSON.stringify({
        reason: 'independent review',
        role: 'analysis',
        write_owner: 'deepseek',
        permission_mode: 'read-only',
        external_impact: 'none',
        cwd: 'C:\\workspace',
        expected_output: 'three observations',
        prompt: 'inspect the directory',
      }),
    },
    callTime: 900,
    content: [{ type: 'text', text: 'Codex run started on thread thread-abc-123 (role analysis, writeOwner deepseek, read-only, externalImpact none)\n\nThree observations.' }],
    isError: false,
    callView: null,
    resultView: null,
    subCalls: [],
    ...over,
  }
}

function makeChat(blocks: readonly ToolCallBlock[]) {
  const nodes = new Map<string, {
    kind: string
    data: unknown
    key: string
    id: string
    target: string
  }>()
  blocks.forEach((block, index) => {
    nodes.set(`k${index}`, { kind: 'tool-call', data: block, key: `k${index}`, id: `n${index}`, target: 'chat' })
  })
  // Nodes the block collector must skip: a non-tool-call kind, a tool-call
  // node with null data, and one with non-object data.
  nodes.set('k-assistant', { kind: 'assistant', data: null, key: 'k-assistant', id: 'n-assistant', target: 'chat' })
  nodes.set('k-null', { kind: 'tool-call', data: null, key: 'k-null', id: 'n-null', target: 'chat' })
  nodes.set('k-scalar', { kind: 'tool-call', data: 42, key: 'k-scalar', id: 'n-scalar', target: 'chat' })
  return {
    order: [...nodes.keys()],
    nodes,
    locations: { getTurn: () => [], getStep: () => [] },
    timeline: { turnOrder: [], turns: new Map() },
    legacy: { nodes: [], turnTimings: new Map(), turnEnds: new Map(), partial: null, runningCalls: [] },
  }
}

function makeRun(over: Partial<CodexRunSnapshot> = {}): CodexRunSnapshot {
  return {
    kind: 'codex/run',
    version: 1,
    threadId: 'thread-abc-123',
    tool: 'codex_delegate',
    status: 'running',
    mode: 'ask',
    startedAt: 1000,
    ...over,
  }
}

function renderView(blocks: readonly ToolCallBlock[], projection?: CodexProjection) {
  const chat = makeChat(blocks)
  const props = {
    useSession: ((selector: (snapshot: { chat: unknown }) => unknown) => selector({ chat })) as never,
    useProjection: (() => projection) as never,
    sessionId: 'session-1' as never,
    t,
  }
  render(<CodexCollaborationView {...props as unknown as ViewProps} />)
}

describe('CodexCollaborationView', () => {
  it('renders the empty state without delegation records', () => {
    renderView([])
    expect(screen.getByText('本会话还没有 Codex 委派记录。')).toBeTruthy()
  })

  it('renders a completed delegation with its logged fields and thread id', () => {
    renderView([runningBlock()])
    expect(screen.getByText('codex_delegate')).toBeTruthy()
    expect(screen.getByText('已完成')).toBeTruthy()
    expect(screen.getByText('independent review')).toBeTruthy()
    expect(screen.getByText('C:\\workspace')).toBeTruthy()
    expect(screen.getByText('three observations')).toBeTruthy()
    expect(screen.getByText('thread-abc-123')).toBeTruthy()
    expect(screen.getByText(/Three observations\./)).toBeTruthy()
  })

  it('renders a running delegation as in-flight without result material', () => {
    renderView([{
      callId: 'call-2',
      name: 'codex_continue',
      argsRaw: JSON.stringify({ prompt: 'follow up', thread_id: 'thread-abc-123' }),
      turn: 2,
      step: 1,
      time: 2000,
      callView: null,
      subCalls: [],
    }])
    expect(screen.getByText('执行中')).toBeTruthy()
    expect(screen.getByText('thread-abc-123')).toBeTruthy()
    expect(screen.getByText('follow up')).toBeTruthy()
  })

  it('renders a failed delegation with the failure status', () => {
    renderView([runningBlock({
      isError: true,
      content: [{ type: 'text', text: 'Codex turn ended failed: boom' }],
    })])
    expect(screen.getByText('已失败')).toBeTruthy()
    expect(screen.getByText(/boom/)).toBeTruthy()
  })

  it('ignores tool calls outside the codex tool family', () => {
    renderView([runningBlock({
      callId: 'call-3',
      call: { name: 'pwsh', argsRaw: '{}' },
    })])
    expect(screen.getByText('本会话还没有 Codex 委派记录。')).toBeTruthy()
  })

  it('shows the mode, quota, and action hints once records exist', () => {
    renderView([runningBlock()])
    expect(screen.getByText(/ask（默认）/)).toBeTruthy()
    expect(screen.getByText(/消耗当前 ChatGPT\/Codex 账户额度/)).toBeTruthy()
    expect(screen.getByText(/codex_interrupt/)).toBeTruthy()
    expect(screen.getByText(/codex_continue/)).toBeTruthy()
  })

  it('prefers the live projection over logged records', () => {
    renderView([runningBlock()], [makeRun({ status: 'completed', role: 'review', writeOwner: 'codex' })])
    expect(screen.getByText('codex_delegate')).toBeTruthy()
    expect(screen.getByText('已完成')).toBeTruthy()
    expect(screen.getByText('复核')).toBeTruthy()
    expect(screen.getByText('Codex')).toBeTruthy()
    expect(screen.queryByText('independent review')).toBeNull()
  })

  it('renders a minimal running snapshot with only the thread id', () => {
    renderView([], [makeRun({ prompt: '', planText: '', messageText: '', commands: [], finalAnswer: '' })])
    expect(screen.getByText('thread-abc-123')).toBeTruthy()
    expect(screen.getByText('执行中')).toBeTruthy()
    expect(screen.queryByText('委派原因')).toBeNull()
  })

  it('renders a completed snapshot with every populated field', () => {
    renderView([], [makeRun({
      status: 'completed',
      role: 'implementation',
      writeOwner: 'deepseek',
      permissionMode: 'read-only',
      externalImpact: 'none',
      cwd: 'C:\\workspace',
      prompt: 'inspect the directory',
      planText: '1. list files',
      messageText: 'Done inspecting.',
      commands: [{ command: 'dir', exitCode: 0, output: 'file list' }],
      fileChanges: 2,
      inputTokens: 120,
      outputTokens: 30,
      connection: { authType: 'chatgpt', planType: 'plus' },
      finalAnswer: 'Three observations.',
    })])
    expect(screen.getByText('实施')).toBeTruthy()
    expect(screen.getByText('DeepSeek')).toBeTruthy()
    expect(screen.getByText('read-only')).toBeTruthy()
    expect(screen.getByText('none')).toBeTruthy()
    expect(screen.getByText('C:\\workspace')).toBeTruthy()
    expect(screen.getByText('inspect the directory')).toBeTruthy()
    expect(screen.getByText('1. list files')).toBeTruthy()
    expect(screen.getByText('Done inspecting.')).toBeTruthy()
    expect(screen.getByText('dir')).toBeTruthy()
    expect(screen.getByText(/2 个文件变化/)).toBeTruthy()
    expect(screen.getByText('120 in / 30 out')).toBeTruthy()
    expect(screen.getByText('chatgpt (plus)')).toBeTruthy()
    expect(screen.getByText('Three observations.')).toBeTruthy()
  })

  it('renders a failed snapshot with the error and a null-exit command', () => {
    renderView([], [makeRun({
      status: 'failed',
      errorMessage: 'boom',
      commands: [{ command: 'rm', exitCode: null, output: '' }],
      connection: { authType: 'apikey', planType: null },
    })])
    expect(screen.getByText('已失败')).toBeTruthy()
    expect(screen.getByText('boom')).toBeTruthy()
    expect(screen.getByText(/rm/)).toBeTruthy()
    expect(screen.getByText(/null/)).toBeTruthy()
    expect(screen.getByText('apikey')).toBeTruthy()
  })

  it('labels an interrupted snapshot', () => {
    renderView([], [makeRun({ status: 'interrupted' })])
    expect(screen.getByText('中断')).toBeTruthy()
  })

  it('renders partial token counts from either side', () => {
    renderView([], [
      makeRun({ inputTokens: 120 }),
      makeRun({ outputTokens: 30, threadId: 'thread-xyz-456' }),
    ])
    expect(screen.getByText('120 in / 0 out')).toBeTruthy()
    expect(screen.getByText('0 in / 30 out')).toBeTruthy()
  })

  it('derives the thread id from the result text when the args carry none', () => {
    renderView([runningBlock({
      call: { name: 'codex_delegate', argsRaw: JSON.stringify({ reason: 'no thread id in args' }) },
      content: [{ type: 'text', text: 'bound to thread other-9999-end' }],
    })])
    expect(screen.getByText('other-9999-end')).toBeTruthy()
  })

  it('skips settled calls whose tool/call fell outside the window', () => {
    renderView([runningBlock({ call: null, callTime: null })])
    expect(screen.getByText('本会话还没有 Codex 委派记录。')).toBeTruthy()
  })

  it('renders a settled call with a null call time and a non-text result block', () => {
    renderView([runningBlock({
      call: { name: 'codex_continue', argsRaw: '{not json' },
      callTime: null,
      content: [{ type: 'reasoning', text: 'hidden' }],
    })])
    expect(screen.getByText('codex_continue')).toBeTruthy()
    expect(screen.getByText('已完成')).toBeTruthy()
    expect(screen.queryByText('hidden')).toBeNull()
  })

  it('ignores non-object, null, and array args payloads', () => {
    renderView([
      runningBlock({ callId: 'call-null', call: { name: 'codex_delegate', argsRaw: 'null' } }),
      runningBlock({ callId: 'call-arr', call: { name: 'codex_delegate', argsRaw: '[]' } }),
      runningBlock({ callId: 'call-str', call: { name: 'codex_delegate', argsRaw: '"str"' } }),
      runningBlock({ callId: 'call-bad', call: { name: 'codex_delegate', argsRaw: JSON.stringify({ role: 42, reason: '' }) } }),
    ])
    expect(screen.getAllByText('codex_delegate')).toHaveLength(4)
    expect(screen.getAllByText('已完成')).toHaveLength(4)
    expect(screen.queryByText('委派原因')).toBeNull()
  })
})
