/**
 * Client-safe run-snapshot vocabulary: the `codex/run` durable shape, the
 * last-write-wins fold, and the `codex` projection view. Pure types over
 * `dsh-session/types`, so both the tool consumer and the browser view import
 * this outlet; the SessionEventMap declaration lives in ./snapshot.ts.
 * @module @deepseek-ai/dsh-codex
 */

import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { CodexCollaborationMode } from './types.ts'

/** One completed command inside a run snapshot. */
export interface CodexRunCommand {
  readonly command: string
  readonly exitCode: number | null
  readonly output: string
}

/**
 * The latest observable state of one Codex run. Throttled intermediate
 * snapshots keep the view live; the terminal snapshot is authoritative.
 */
export interface CodexRunSnapshot {
  readonly kind: 'codex/run'
  readonly version: 1
  /** Stable run identity (the Codex thread id — one active run per thread). */
  readonly threadId: string
  /** The tool that started this run. */
  readonly tool: 'codex_delegate' | 'codex_continue'
  readonly status: 'running' | 'completed' | 'failed' | 'interrupted'
  /** Collaboration mode this run executed under. */
  readonly mode: CodexCollaborationMode
  readonly role?: string
  readonly writeOwner?: string
  readonly permissionMode?: string
  readonly externalImpact?: string
  readonly cwd?: string
  readonly prompt?: string
  /** Accumulated plan text. */
  readonly planText?: string
  /** Accumulated agent message text. */
  readonly messageText?: string
  /** Commands completed so far. */
  readonly commands?: readonly CodexRunCommand[]
  /** File-change completions observed so far. */
  readonly fileChanges?: number
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly finalAnswer?: string
  readonly errorMessage?: string
  /** Desensitized provider connection facts captured at run start. */
  readonly connection?: { readonly authType: string; readonly planType: string | null }
  /** Epoch ms when the run started. */
  readonly startedAt: number
}

/**
 * Fold the latest `codex/run` snapshot per thread from the session log.
 * @param events - the session log, ascending.
 * @returns the latest snapshot per thread, keyed by thread id.
 */
export function foldCodexRuns(
  events: readonly SessionEvent[],
): ReadonlyMap<string, CodexRunSnapshot> {
  const runs = new Map<string, CodexRunSnapshot>()
  for (const event of events) {
    if (event.type !== 'codex/run') continue
    const data = event.data
    if (typeof data.threadId === 'string' && data.threadId.length > 0) {
      runs.set(data.threadId, data)
    }
  }
  return runs
}

/** The `codex` projection value: latest run snapshots, newest-first. */
export type CodexProjection = readonly CodexRunSnapshot[]

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Latest observable state of one Codex run (last-write-wins per thread).
     */
    'codex/run': CodexRunSnapshot
  }
}

/** Build the newest-first projection view from one folded run map. */
export function codexProjectionView(runs: ReadonlyMap<string, CodexRunSnapshot>): CodexProjection {
  return [...runs.values()].sort((left, right) => right.startedAt - left.startedAt)
}
