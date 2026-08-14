/**
 * Host-side re-export marker: keeps the `codex/run` SessionEventMap merge
 * reachable through the package root without moving the shape out of the
 * client-safe outlet (./run-types.ts owns the declarations).
 * @module @deepseek-ai/dsh-codex
 */

export type { CodexProjection, CodexRunCommand, CodexRunSnapshot } from './run-types.ts'
export { codexProjectionView, foldCodexRuns } from './run-types.ts'
