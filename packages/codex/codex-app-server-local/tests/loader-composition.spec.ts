// Real-composition proof for the provider: a cordis.yml boots the Loader with
// the local subprocess provider and this plugin over a spawned fake app-server
// process, then one delegation runs to completion through the real pipes.
// The fake process never touches the network or the filesystem.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { CodexDelegationRequest } from '@deepseek-ai/dsh-codex'
import * as CodexProvider from '../src/index.ts'
import { LocalCodexRuntime } from '../src/index.ts'

const FAKE_SERVER = fileURLToPath(new URL('./fake-app-server.mjs', import.meta.url))

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const REQUEST: CodexDelegationRequest = {
  reason: 'loader composition proof',
  role: 'analysis',
  writeOwner: 'deepseek',
  cwd: 'C:\\workspace',
  scope: ['C:\\workspace'],
  expectedOutput: 'three observations',
  permissionMode: 'read-only',
  externalImpact: 'none',
  prompt: 'inspect',
}

/** Boot one cordis.yml through the real Loader with the given provider config lines. */
async function bootAsync(configLines: readonly string[]): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-codex-provider-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-subprocess-local'",
    "- name: '@deepseek-ai/dsh-codex-app-server-local'",
    '  config:',
    ...configLines,
    '',
  ].join('\n'))
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
    ['@deepseek-ai/dsh-codex-app-server-local', CodexProvider],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

describe('codex-app-server-local real Loader composition', () => {
  it('boots through cordis.yml and fails loudly when codexBin is not absolute', async () => {
    await expect(bootAsync([
      "    codexBin: 'relative\\codex.cmd'",
    ])).rejects.toThrow('absolute')
  }, 30_000)

  it('delegates one turn to completion through a real spawned fake app-server', async () => {
    process.env.FAKE_SCENARIO = 'full-run'
    try {
      const ctx = await bootAsync([
        `    codexBin: '${process.execPath.replaceAll('\\', '\\\\')}'`,
        '    requestTimeoutMs: 30000',
      ])
      // Point the spawn argv at the fixture: [node, fake-app-server.mjs].
      const runtime = ctx.codex as unknown as LocalCodexRuntime
      runtime.internals.resolveArgv = () => [process.execPath, FAKE_SERVER]
      const run = await runtime.delegate(REQUEST)
      await expect(run.terminal).resolves.toMatchObject({ status: 'completed', finalAnswer: 'Three observations: a, b, c.' })
      expect(runtime.status().activeRuns).toBe(0)
    } finally {
      delete process.env.FAKE_SCENARIO
    }
  }, 30_000)
})
