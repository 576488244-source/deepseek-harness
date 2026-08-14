// Wire-layer tests over in-memory streams: whitelist enforcement, the
// pre-handshake rejection, unknown server-request failure, and approval
// decision mapping. No subprocess involved.
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { CodexAppServerConnection } from '../src/wire.ts'
import { projectApprovalRequest } from '../src/wire.ts'

type JsonObject = Record<string, unknown>

class ProtocolPeer {
  private buffer = ''
  private readonly frames: JsonObject[] = []
  private readonly wakeups = new Set<() => void>()

  constructor(
    input: PassThrough,
    private readonly output: PassThrough,
  ) {
    input.on('data', (chunk: Buffer | string) => {
      this.buffer += chunk.toString()
      for (;;) {
        const newline = this.buffer.indexOf('\n')
        if (newline < 0) break
        const line = this.buffer.slice(0, newline)
        this.buffer = this.buffer.slice(newline + 1)
        if (line.trim().length > 0) this.frames.push(JSON.parse(line) as JsonObject)
      }
      for (const wake of this.wakeups) wake()
      this.wakeups.clear()
    })
  }

  async next(predicate: (frame: JsonObject) => boolean): Promise<JsonObject> {
    for (;;) {
      const index = this.frames.findIndex(predicate)
      if (index >= 0) return this.frames.splice(index, 1)[0]!
      await new Promise<void>((resolve) => { this.wakeups.add(resolve) })
    }
  }

  nextMethod(method: string): Promise<JsonObject> {
    return this.next(frame => frame.method === method)
  }

  nextResponse(id: unknown): Promise<JsonObject> {
    return this.next(frame => frame.id === id && frame.method === undefined)
  }

  send(...frames: readonly JsonObject[]): void {
    this.output.write(`${frames.map(frame => JSON.stringify(frame)).join('\n')}\n`)
  }

  respond(requestFrame: JsonObject, result: unknown): void {
    this.send({ id: requestFrame.id, result })
  }
}

interface Boot {
  readonly connection: CodexAppServerConnection
  readonly peer: ProtocolPeer
  readonly toChild: PassThrough
}

function boot(overrides: Partial<ConstructorParameters<typeof CodexAppServerConnection>[2]> = {}): Boot {
  const fromChild = new PassThrough()
  const toChild = new PassThrough()
  const peer = new ProtocolPeer(toChild, fromChild)
  const connection = new CodexAppServerConnection(fromChild, toChild, {
    clientInfo: { name: 'test', title: 'Test', version: '0.0.0' },
    onNotification: () => {},
    onApproval: async () => 'decline',
    onFatal: () => {},
    ...overrides,
  })
  connection.start()
  return { connection, peer, toChild }
}

describe('CodexAppServerConnection wire layer', () => {
  it('refuses a whitelisted-method call before the handshake', async () => {
    const { connection } = boot()
    await expect(connection.request('account/read', {}))
      .rejects.toThrow()
  })

  it('rejects non-whitelisted client methods after the handshake', async () => {
    const { connection, peer } = boot()
    const initialize = peer.nextMethod('initialize')
    const handshake = connection.initialize(new AbortController().signal)
    const initFrame = await initialize
    peer.respond(initFrame, { userAgent: 'fake', codexHome: 'C:\\fake\\.codex', platformFamily: 'windows', platformOs: 'windows' })
    await peer.nextMethod('initialized')
    const accountFrame = await peer.nextMethod('account/read')
    peer.respond(accountFrame, { account: { type: 'chatgpt', email: 'fake@example.com', planType: 'pro' }, requiresOpenaiAuth: false })
    await handshake
    await expect(connection.request('thread/delete', { threadId: 'x' }))
      .rejects.toThrow('not allowed')
    connection.close()
  })

  it('rejects unknown server-initiated requests loudly', async () => {
    const { connection, peer } = boot()
    peer.send({ method: 'marketplace/upgrade', id: 'sr-9', params: {} })
    const response = await peer.nextResponse('sr-9')
    expect(response.error).toBeDefined()
    expect(String((response.error as JsonObject).message)).toContain('unsupported app-server request')
    connection.close()
  })

  it('rejects account login requests from the server side', async () => {
    const { connection, peer } = boot()
    peer.send({ method: 'account/login/start', id: 'sr-10', params: {} })
    const response = await peer.nextResponse('sr-10')
    expect(response.error).toBeDefined()
    expect(String((response.error as JsonObject).message)).toContain('login')
    connection.close()
  })

  it('answers a command approval with the handler decision', async () => {
    const { connection, peer } = boot({ onApproval: async () => 'acceptForSession' })
    peer.send({
      method: 'item/commandExecution/requestApproval',
      id: 'sr-11',
      params: { itemId: 'i1', startedAtMs: 1, threadId: 't1', turnId: 'u1', command: 'npm publish', cwd: 'C:\\pkg', reason: null },
    })
    const response = await peer.nextResponse('sr-11')
    expect(response.result).toEqual({ decision: 'acceptForSession' })
    connection.close()
  })

  it('projects a network approval context into the projected request', () => {
    const projected = projectApprovalRequest('item/commandExecution/requestApproval', {
      itemId: 'i1',
      startedAtMs: 1,
      threadId: 't1',
      turnId: 'u1',
      command: 'curl https://example.com',
      cwd: 'C:\\pkg',
      networkApprovalContext: { host: 'example.com', protocol: 'https' },
    })
    expect(projected).toMatchObject({ kind: 'network', host: 'example.com', protocol: 'https', threadId: 't1' })
  })

  it('projects a plain command approval as the command kind', () => {
    const projected = projectApprovalRequest('item/commandExecution/requestApproval', {
      itemId: 'i1',
      startedAtMs: 1,
      threadId: 't1',
      turnId: 'u1',
      command: 'git status',
      cwd: 'C:\\pkg',
      networkApprovalContext: null,
    })
    expect(projected).toMatchObject({ kind: 'command', command: 'git status', cwd: 'C:\\pkg' })
  })
})
