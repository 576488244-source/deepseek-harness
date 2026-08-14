/**
 * Vocabulary for the Codex collaboration Service Definition: one-way
 * delegation requests, projected run events, approval decisions, and
 * terminal results. Wire protocol framing and thread ownership belong to
 * providers; session mapping and model-facing tools belong to consumers.
 * @module @deepseek-ai/dsh-codex/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/**
 * User-visible collaboration mode for one session. `off` forbids every
 * delegation, `ask` (the default) requires confirmation per delegation, and
 * `auto-read-only` admits read-only analysis/review delegations without a
 * per-delegation confirmation while every write, command, and network action
 * still requires approval.
 */
export type CodexCollaborationMode = 'off' | 'ask' | 'auto-read-only'

/** Codex thread id, as returned by the app-server `thread/start`/`thread/resume` responses. */
export type CodexThreadId = Branded<'CodexThreadId'>

/** Codex turn id, as returned by `turn/start` and echoed by turn notifications. */
export type CodexTurnId = Branded<'CodexTurnId'>

/**
 * The requesting side's stated role for this delegation. `implementation`
 * implies a write owner; `analysis`/`review` must stay read-only.
 */
export type CodexRole = 'analysis' | 'review' | 'implementation'

/** Which collaborator may modify the workspace for this delegation. */
export type CodexWriteOwner = 'deepseek' | 'codex' | 'none'

/**
 * The Codex-side sandbox for this delegation. `read-only` permits reads and
 * read-only commands; `workspace-write` additionally permits writes inside
 * the thread cwd. `danger-full-access` is never offered by this seam.
 */
export type CodexPermissionMode = 'read-only' | 'workspace-write'

/** External-effect classification, surfaced verbatim to approval UI and logs. */
export type CodexExternalImpact = 'none' | 'network' | 'paid' | 'publish' | 'send' | 'upload' | 'delete' | 'deploy'

/**
 * One delegation request: the complete statement a consumer sends a provider.
 * The consumer has already rebuilt cwd, permissions, and write ownership from
 * server-side facts; a provider never trusts model-supplied paths or modes.
 */
export interface CodexDelegationRequest {
  /** Why another model is needed, in the requesting model's words. */
  reason: string
  /** The stated role, driving the provider's permission checks. */
  role: CodexRole
  /** Which collaborator owns writes for this delegation's workspace. */
  writeOwner: CodexWriteOwner
  /** Absolute working directory for the Codex thread. */
  cwd: string
  /** Paths the delegation may read or modify; every entry is absolute. */
  scope: readonly string[]
  /** What Codex must return, described concretely for the user. */
  expectedOutput: string
  /** Codex-side sandbox mode. */
  permissionMode: CodexPermissionMode
  /** External-effect classification. */
  externalImpact: CodexExternalImpact
  /** The task text sent to Codex as the turn input. */
  prompt: string
}

/** What kind of action a server-initiated approval request is about. */
export type CodexApprovalKind = 'command' | 'fileChange' | 'permissions' | 'network' | 'unknown'

/**
 * One server-initiated approval request projected for the Harness approval
 * channel. The provider answers the originating JSON-RPC request directly, so
 * no business-level id crosses this boundary: the wire transport pairs the
 * decision with the exact server callback.
 */
export interface CodexApprovalRequest {
  /** The action being approved. */
  readonly kind: CodexApprovalKind
  /** Thread/turn this request belongs to. */
  readonly threadId: CodexThreadId
  readonly turnId: CodexTurnId
  /** Command text (command kind). */
  readonly command?: string
  /** Command working directory (command kind). */
  readonly cwd?: string
  /** Network target host, when a network approval carries one. */
  readonly host?: string
  /** Network target protocol, when present. */
  readonly protocol?: string
  /** Server-supplied reason, when present. */
  readonly reason?: string
}

/** The decisions a consumer may answer an approval request with. */
export type CodexApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'

/**
 * One projected run event, independent of the wire protocol: plans, agent
 * message deltas, command deltas, completed file changes, token usage, and
 * approval requests. Providers translate app-server notifications into this
 * vocabulary; consumers present it or discard it.
 */
export type CodexRunEvent =
  | { readonly kind: 'plan-delta'; readonly text: string }
  | { readonly kind: 'agent-message-delta'; readonly text: string }
  | { readonly kind: 'command-delta'; readonly text: string }
  | { readonly kind: 'command-completed'; readonly command: string; readonly exitCode: number | null; readonly output: string }
  | { readonly kind: 'file-change-completed'; readonly summary: string }
  | { readonly kind: 'token-usage'; readonly inputTokens: number; readonly outputTokens: number }
  | { readonly kind: 'approval'; readonly request: CodexApprovalRequest }
  | { readonly kind: 'status'; readonly status: string }
  | { readonly kind: 'warning'; readonly message: string }

/** Terminal status of one Codex turn, mirrored from the wire turn status. */
export type CodexTerminalStatus = 'completed' | 'interrupted' | 'failed'

/** The authoritative terminal result of one delegation run. */
export interface CodexTerminalResult {
  /** Turn terminal status. */
  readonly status: CodexTerminalStatus
  /** Server-reported failure detail, when the turn failed. */
  readonly errorMessage?: string
  /** Codex error classification, when the server supplied one. */
  readonly codexErrorInfo?: string
  /** Final answer text, when the turn completed with one. */
  readonly finalAnswer?: string
  /** Accumulated token usage, when the server reported any. */
  readonly tokens?: { readonly input: number; readonly output: number }
}

/** A live delegation run: the projected event stream plus the terminal result. */
export interface CodexRunHandle {
  /** The thread this run executes on. */
  readonly threadId: CodexThreadId
  /** The active turn id. */
  readonly turnId: CodexTurnId
  /** Projected run events; ends when the turn terminates or the run is disposed. */
  readonly events: AsyncIterable<CodexRunEvent>
  /** Resolves when the turn reaches a terminal status. */
  readonly terminal: Promise<CodexTerminalResult>
  /** Ask the app-server to interrupt the active turn. Idempotent. */
  interrupt(): void
}

/** Options for starting a delegation run. */
export interface CodexDelegateOptions {
  /** Reuse this thread (`thread/resume`) instead of starting a new one. */
  readonly threadId?: CodexThreadId
  /** Aborts the run locally: the provider interrupts and settles `interrupted`. */
  readonly signal?: AbortSignal
  /**
   * Consumer-installed approval responder: each server-initiated approval
   * request is routed here; the returned decision travels back under the
   * original wire id. Absent a responder the provider declines, failing closed.
   */
  readonly approvalHandler?: (request: CodexApprovalRequest) => Promise<CodexApprovalDecision>
  /** Model override for this turn, when the deployment configures one. */
  readonly model?: string
}

/** Desensitized account summary for status surfaces. */
export interface CodexAccountSummary {
  /** Auth mode the server reported. */
  readonly authType: 'chatgpt' | 'apikey' | 'other' | 'unknown'
  /** Plan type, when reported. */
  readonly planType: string | null
  /** Codex rate-limit usage percentage, when reported. */
  readonly rateLimitUsedPercent: number | null
}
