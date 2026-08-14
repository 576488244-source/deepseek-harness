/**
 * Durable collaboration-mode vocabulary: the `codex/mode` session event a
 * human `/codex-mode` command appends, and the pure last-wins fold consumers
 * use to resolve one session's effective mode. Kept beside the seam's types
 * because the mode is seam vocabulary shared by the tool consumer and the
 * future settings UI.
 * @module @deepseek-ai/dsh-codex
 */

import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { CodexCollaborationMode } from './types.ts'

/** Payload of one durable `codex/mode` session event. */
export interface CodexModeChange {
  readonly kind: 'codex/mode'
  readonly version: 1
  /** The mode this change pins for the session. */
  readonly mode: CodexCollaborationMode
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Human-chosen collaboration mode for this session (last-write-wins).
     */
    'codex/mode': CodexModeChange
  }
}

/** The closed mode set, as a runtime list for parsing and validation. */
export const CODEX_COLLABORATION_MODES: readonly CodexCollaborationMode[] = ['off', 'ask', 'auto-read-only']

/**
 * Fold the effective mode of one session from its durable events.
 * @param events - the session log, ascending.
 * @param fallback - deployment default when no `codex/mode` event exists.
 * @returns the latest pinned mode, or the fallback.
 */
export function foldCodexMode(
  events: readonly SessionEvent[],
  fallback: CodexCollaborationMode,
): CodexCollaborationMode {
  let mode = fallback
  for (const event of events) {
    if (event.type === 'codex/mode') {
      const data = event.data
      if (CODEX_COLLABORATION_MODES.includes(data.mode)) mode = data.mode
    }
  }
  return mode
}
