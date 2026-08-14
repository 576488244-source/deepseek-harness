// Pure fold/view tests for the run-snapshot vocabulary: last-write-wins per
// thread, the newest-first projection view, and the mode fold.
import { describe, expect, it } from 'vitest'
import { foldCodexMode } from '../src/mode.ts'
import { codexProjectionView, foldCodexRuns } from '../src/run-types.ts'
import type { CodexRunSnapshot } from '../src/run-types.ts'

function run(threadId: string, startedAt: number, over: Partial<CodexRunSnapshot> = {}): CodexRunSnapshot {
  return {
    kind: 'codex/run',
    version: 1,
    threadId,
    tool: 'codex_delegate',
    status: 'running',
    mode: 'ask',
    startedAt,
    ...over,
  }
}

function event(seq: number, data: CodexRunSnapshot) {
  return { type: 'codex/run', seq, time: seq, data } as const
}

describe('foldCodexRuns', () => {
  it('keeps only the latest snapshot per thread', () => {
    const folded = foldCodexRuns([
      event(0, run('a', 10)),
      event(1, run('b', 11)),
      event(2, run('a', 12, { status: 'completed' })),
    ])
    expect([...folded.keys()]).toEqual(['a', 'b'])
    expect(folded.get('a')?.status).toBe('completed')
    expect(folded.get('a')?.startedAt).toBe(12)
  })

  it('ignores events of other types and snapshots without a thread id', () => {
    const folded = foldCodexRuns([
      { type: 'codex/mode', seq: 0, time: 0, data: { kind: 'codex/mode', version: 1, mode: 'ask' } },
      event(1, run('', 10)),
      event(2, run('a', 11)),
    ])
    expect([...folded.keys()]).toEqual(['a'])
  })
})

describe('codexProjectionView', () => {
  it('orders snapshots newest-first by startedAt', () => {
    const view = codexProjectionView(foldCodexRuns([
      event(0, run('a', 10)),
      event(1, run('b', 30)),
      event(2, run('c', 20)),
    ]))
    expect(view.map(entry => entry.threadId)).toEqual(['b', 'c', 'a'])
  })

  it('returns an empty view for an empty fold', () => {
    expect(codexProjectionView(new Map())).toEqual([])
  })
})

describe('foldCodexMode', () => {
  it('falls back when no mode event exists', () => {
    expect(foldCodexMode([], 'ask')).toBe('ask')
  })

  it('keeps the last valid mode change', () => {
    const folded = foldCodexMode([
      { type: 'codex/mode', seq: 0, time: 0, data: { kind: 'codex/mode', version: 1, mode: 'off' } },
      { type: 'codex/mode', seq: 1, time: 1, data: { kind: 'codex/mode', version: 1, mode: 'auto-read-only' } },
    ], 'ask')
    expect(folded).toBe('auto-read-only')
  })
})
