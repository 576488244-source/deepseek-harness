/**
 * Durable taskboard-linkage vocabulary: the `codex/taskboard` session event
 * binding one session to a taskboard execution plan, and the wire DTOs of the
 * approved local API this plugin consumes.
 * @module @deepseek-ai/dsh-taskboard-link
 */

/** Payload of one durable `codex/taskboard` session event (last-write-wins). */
export interface CodexTaskboardLink {
  readonly kind: 'codex/taskboard'
  readonly version: 1
  /** Taskboard task id the session collaborates on. */
  readonly taskId: string
  /** Taskboard execution-plan id (the shared `taskId + executionPlanId` key). */
  readonly planId: string
  /** Plan `updatedAt` at link time (optimistic-concurrency precondition). */
  readonly planUpdatedAt: string
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Human-chosen taskboard execution-plan linkage for this session.
     */
    'codex/taskboard': CodexTaskboardLink
  }
}

/** Fold the session's latest taskboard linkage, if any. */
export function foldTaskboardLink(
  events: readonly import('@deepseek-ai/dsh-session/types').SessionEvent[],
): CodexTaskboardLink | undefined {
  let link: CodexTaskboardLink | undefined
  for (const event of events) {
    if (event.type === 'codex/taskboard') {
      const data = event.data
      if (typeof data.taskId === 'string' && data.taskId.length > 0
        && typeof data.planId === 'string' && data.planId.length > 0
        && typeof data.planUpdatedAt === 'string' && data.planUpdatedAt.length > 0) {
        link = data
      }
    }
  }
  return link
}

/** The execution-plan view returned by the local API (fields this plugin reads). */
export interface TaskboardPlan {
  readonly id: string
  readonly taskId: string
  readonly status: string
  readonly riskLevel: string
  readonly updatedAt: string
  readonly planJson?: {
    readonly goal?: string
    readonly cost?: string
    readonly externalEffects?: readonly string[]
  }
}
