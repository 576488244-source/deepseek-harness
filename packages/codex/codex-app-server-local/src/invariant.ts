/**
 * Package-owned invariant companion for
 * `@deepseek-ai/dsh-codex-app-server-local`.
 * @module @deepseek-ai/dsh-codex-app-server-local/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-codex-app-server-local'

/** Cordis companion plugin name. */
export const name = 'codex-app-server-local-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: child-process ownership belongs to the subprocess
 * service and run/terminal pairing belongs to the provider's own lifecycle.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - plugin context carrying the invariant registry.
 * @returns the installed registration's disposer.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
