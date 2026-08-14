// @vitest-environment jsdom
/**
 * ui-codex browser half on a real cordis Context with fake slot/locale
 * faces: the plugin registers the codex-collaboration tab at
 * conversation.view, the label renders through the locale dictionary, and
 * disposal rides the plugin fiber (HMR safety). The node half mounts over
 * the same Context.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup } from '@testing-library/react'
import { SlotRegistry } from '@deepseek-ai/dsh-client-runtime/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'

afterEach(cleanup)

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: { 'conversation.view': { kind: 'list', scope: 'session' } },
  } as never, (() => null) as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  const entry = () => {
    const found = ctx.slots.entries('conversation.view')[0]
    if (found === undefined) return undefined
    return { ...found.options, locale: found.locale, label: found.options.label }
  }
  return { ctx, fiber, entry }
}

describe('ui-codex browser plugin', () => {
  it('registers the codex collaboration tab at conversation.view', async () => {
    const b = await bench()
    await b.fiber.await()
    expect(b.entry()).toMatchObject({ id: 'codex-collaboration', order: 20, locale: 'codex' })
    const label = b.entry()?.label
    expect(typeof label).toBe('function')
    // The label rides the locale dictionary; the runtime default language
    // decides which registered string surfaces.
    if (typeof label === 'function') {
      expect(['Codex 协作', 'Codex Collaboration']).toContain(label())
    }
    await b.fiber.dispose()
  })

  it('drops the tab when the plugin fiber unloads (HMR safety)', async () => {
    const b = await bench()
    await b.fiber.await()
    expect(b.entry()).toBeDefined()
    await b.fiber.dispose()
    expect(b.entry()).toBeUndefined()
  })

  it('mounts the node half without host-side behavior', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
