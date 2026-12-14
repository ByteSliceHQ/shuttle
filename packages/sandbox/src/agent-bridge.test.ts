import { describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { syncAgentBridge, type AgentBridge } from './agent-bridge'
import { agentBridge } from './agent-bridge.gen'
import type { SandboxHost } from './host'

/** A `SandboxHost` over this machine's files and shell, as the sandbox's would be. */
function localHost(): SandboxHost & { readonly ran: string[][] } {
  const ran: string[][] = []

  return {
    ran,
    async exec(argv) {
      ran.push(argv)

      const done = Bun.spawnSync(argv)

      const output = {
        stdout: new Uint8Array(done.stdout).buffer,
        stderr: new Uint8Array(done.stderr).buffer,
        exitCode: done.exitCode,
      }

      return { output: async () => output }
    },
    async readFile(path) {
      return readFileSync(path, 'utf8')
    },
    async writeFile(path, content) {
      writeFileSync(path, content)
    },
    async readBytes(path) {
      return new Uint8Array(readFileSync(path))
    },
    async writeBytes(path, content) {
      writeFileSync(path, content)
    },
    async mkdir(path) {
      mkdirSync(path, { recursive: true })
    },
  }
}

const bridge = (digest: string, text: string): AgentBridge => ({
  digest,
  files: { 'main.ts': `// main ${text}`, 'lsp/cli.ts': `// cli ${text}` },
})

describe('syncAgentBridge', () => {
  test("replaces the image's bridge once, and leaves the files it does not bundle", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'agent-bridge-')), 'opt/shuttle-bridge')

    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'main.ts'), '// the image')
    writeFileSync(join(dir, 'mcp.js'), '// the image')

    const host = localHost()

    expect(await syncAgentBridge(host, { bridge: bridge('aaaa', 'new'), dir })).toBe('written')
    expect(readFileSync(join(dir, 'main.ts'), 'utf8')).toBe('// main new')
    expect(readFileSync(join(dir, 'lsp/cli.ts'), 'utf8')).toBe('// cli new')
    expect(readFileSync(join(dir, '.shuttle-bridge-digest'), 'utf8')).toBe('aaaa')
    expect(readFileSync(join(dir, 'mcp.js'), 'utf8')).toBe('// the image')
    expect(existsSync(join(dir, 'main.ts.next'))).toBe(false)

    // Already there: only the digest is read.
    const runs = host.ran.length

    expect(await syncAgentBridge(host, { bridge: bridge('aaaa', 'new'), dir })).toBe('current')
    expect(host.ran).toHaveLength(runs)

    // A newer bridge replaces it.
    expect(await syncAgentBridge(host, { bridge: bridge('bbbb', 'newer'), dir })).toBe('written')
    expect(readFileSync(join(dir, 'main.ts'), 'utf8')).toBe('// main newer')
  })

  test('a sync cut short before the digest is written is done again', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'agent-bridge-')), 'bridge')
    const host = localHost()

    const failing: SandboxHost = {
      ...host,
      async exec() {
        const output = {
          stdout: new ArrayBuffer(0),
          stderr: new TextEncoder().encode('no space').buffer,
          exitCode: 1,
        }

        return { output: async () => output }
      },
    }

    expect(syncAgentBridge(failing, { bridge: bridge('cccc', 'x'), dir })).rejects.toThrow(
      'no space',
    )

    expect(await syncAgentBridge(host, { bridge: bridge('cccc', 'x'), dir })).toBe('written')
  })
})

describe('the bundled bridge', () => {
  test('is one file per entrypoint, with nothing to import beside it', () => {
    expect(Object.keys(agentBridge.files).toSorted()).toEqual([
      'lsp/cli.ts',
      'lsp/daemon.ts',
      'main.ts',
    ])

    expect(agentBridge.digest).toMatch(/^[0-9a-f]{16}$/)

    for (const text of Object.values(agentBridge.files)) {
      expect(text).not.toMatch(/from ["']\.\.?\//)
    }
  })

  // Copied to `.mjs`, as Node before 23 runs no `.ts`; sandboxes run Node 24 on the `.ts` path.
  test.skipIf(Bun.which('node') === null)(
    "serves Shuttle's MCP tools under Node, inspect_browser among them",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-run-'))
      const runs = join(dir, 'run')

      writeFileSync(join(dir, 'main.ts'), agentBridge.files['main.ts'] ?? '')
      copyFileSync(join(dir, 'main.ts'), join(dir, 'main.mjs'))
      mkdirSync(runs)

      const server = Bun.spawn(['node', join(dir, 'main.mjs'), 'mcp', '--dir', runs], {
        stdin: 'pipe',
        stdout: 'pipe',
      })

      void server.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })}\n`,
      )

      void server.stdin.end()

      const reply = await new Response(server.stdout).text()

      expect(reply).toContain('"serverInfo":{"name":"shuttle"')
      expect(reply).toContain('inspect_browser')
    },
  )
})
