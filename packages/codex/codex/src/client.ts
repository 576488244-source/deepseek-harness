/**
 * Client-safe type outlet for the Codex seam: the collaboration vocabulary
 * and the run-snapshot projection. Browser halves import this entrypoint;
 * the type-only `codex/run` SessionEventMap merge travels with run-types, so
 * client code can also name the durable snapshot event.
 * @module @deepseek-ai/dsh-codex/client
 */

export type {
  CodexCollaborationMode,
  CodexPermissionMode,
  CodexRole,
  CodexWriteOwner,
} from './types.ts'
export type { CodexProjection, CodexRunCommand, CodexRunSnapshot } from './run-types.ts'
