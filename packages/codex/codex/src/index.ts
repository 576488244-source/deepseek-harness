/**
 * Service Definition for the Codex collaboration seam (`ctx.codex`):
 * delegation of analysis, review, or implementation work to a local Codex
 * app-server with projected events, Harness-routed approval decisions, and
 * authoritative terminal results. Providers own the app-server process and
 * wire protocol; consumers own session mapping, model tools, and presentation.
 * @module @deepseek-ai/dsh-codex
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {
  CodexAccountSummary,
  CodexDelegateOptions,
  CodexDelegationRequest,
  CodexRunHandle,
  CodexThreadId,
  CodexTurnId,
} from './types.ts'

export type {
  CodexAccountSummary,
  CodexApprovalDecision,
  CodexApprovalKind,
  CodexApprovalRequest,
  CodexCollaborationMode,
  CodexDelegateOptions,
  CodexDelegationRequest,
  CodexExternalImpact,
  CodexPermissionMode,
  CodexRole,
  CodexRunEvent,
  CodexRunHandle,
  CodexTerminalResult,
  CodexTerminalStatus,
  CodexThreadId,
  CodexTurnId,
  CodexWriteOwner,
} from './types.ts'
export { CODEX_COLLABORATION_MODES, foldCodexMode } from './mode.ts'
export type { CodexModeChange } from './mode.ts'
// Value re-exports keep the SessionEventMap/SessionProjectionMap declaration
// merges (./run-types.ts) alive in consuming programs.
export { codexProjectionView, foldCodexRuns } from './snapshot.ts'
export type { CodexProjection, CodexRunCommand, CodexRunSnapshot } from './snapshot.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    codex: CodexRuntime
  }
}

/**
 * Abstract Codex collaboration service. Subclass, implement, and load the
 * subclass as a plugin — it registers as `ctx.codex` (one implementation per
 * context; loading a second throws, which is cordis' standard
 * duplicate-service behavior).
 *
 * Implementations must honor these semantics:
 * - {@link delegate} validates the request's server-side facts (absolute cwd,
 *   mode/write-owner consistency) before any process or model activity, and
 *   returns a live {@link CodexRunHandle} once the thread is known.
 * - {@link CodexRunHandle.terminal} settles with the authoritative wire
 *   terminal status; a provider-side crash marks active runs `failed` and
 *   never auto-replays them.
 * - Approval requests reach the per-run handler (or are declined, failing
 *   closed); the decision travels back under the original wire id.
 * - Disposal terminates the app-server child and awaits its exit.
 */
export abstract class CodexRuntime extends Service {
  constructor(ctx: Context) {
    super(ctx, 'codex')
  }

  /**
   * Read the current account summary (auth type, plan, rate-limit usage).
   * @param signal - aborts the read.
   * @returns the desensitized summary.
   */
  abstract account(signal?: AbortSignal): Promise<CodexAccountSummary>

  /**
   * Start one delegation run: a new thread, or a continuation on an existing
   * one via {@link CodexDelegateOptions.threadId}.
   * @param request - the validated delegation statement.
   * @param options - thread reuse, cancellation, approval responder, model.
   * @returns the live run handle.
   */
  abstract delegate(
    request: CodexDelegationRequest,
    options?: CodexDelegateOptions,
  ): Promise<CodexRunHandle>

  /**
   * Ask the app-server to interrupt an active turn.
   * @param threadId - the thread owning the turn.
   * @param turnId - the turn to interrupt; absent targets the active turn.
   */
  abstract interrupt(threadId: CodexThreadId, turnId?: CodexTurnId): Promise<void>

  /**
   * Read the provider's live status: connection facts and active runs.
   * @returns provider-owned snapshot (plain data, no live objects).
   */
  abstract status(): { readonly connected: boolean; readonly activeRuns: number }
}

export default CodexRuntime
