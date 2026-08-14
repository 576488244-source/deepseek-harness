/**
 * Codex collaboration surface plugin, browser half: one conversation.view
 * tab listing the session's logged delegations. Read-only projection — live
 * status and stop/continue actions remain model tools, matching the ui-jobs
 * read-only-list precedent.
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the 'conversation.view' SlotMap row (declared by the slot's
// owning package) must be in the program for the register calls to type.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { CodexProjection } from '@deepseek-ai/dsh-codex/client'
import { CodexCollaborationView } from './CodexCollaborationView.tsx'
import { en, NS, zh, type CodexKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The Codex collaboration view's copy. */
    codex: CodexKey
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /**
     * The session's latest Codex run snapshots, newest-first (each `codex/run`
     * event carries the complete current state, so the fold is last-wins).
     */
    codex: CodexProjection
  }
}

/** Required services: the conversation slot and the locale dictionary. */
export const inject = ['slots', 'locale']

/**
 * Client plugin body: register the Codex collaboration view tab. The
 * registration rides the slot service's effect wrapper, so plugin unload
 * removes the tab.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-codex: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'codex-collaboration',
    order: 20,
    locale: NS,
    label: () => t('view.codex'),
  }, CodexCollaborationView))
}
