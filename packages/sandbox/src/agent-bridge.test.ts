import { describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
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
      'browser/cli.ts',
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

  // The command used to start the daemon inside itself once bundled, so it answered and then
  // never ended: every write to a TypeScript file waited out its timeout.
  test.skipIf(Bun.which('node') === null)(
    'ends the language server command once it has answered',
    async () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-bridge-lsp-')))
      const cli = join(dir, 'cli.mjs')

      writeFileSync(cli, agentBridge.files['lsp/cli.ts'] ?? '')

      // Asked nothing it understands, so no daemon has a part in when it ends.
      const command = Bun.spawn(['node', cli], {
        env: { ...process.env, SHUTTLE_LSP_SOCKET: join(dir, 'lsp.sock') },
        stderr: 'pipe',
        timeout: 4000,
      })

      expect(await new Response(command.stderr).text()).toContain('usage: shuttle-lsp')
      expect(await command.exited).toBe(2)
    },
  )
})

/** Whether this machine's Node runs TypeScript as it is, as a sandbox's does. */
function nodeRunsTypeScript(): boolean {
  if (Bun.which('node') === null) {
    return false
  }

  const probe = Bun.spawnSync(['node', '-p', 'process.features.typescript'])

  return probe.stdout.toString().trim() === 'strip'
}

describe("the image's bridge", () => {
  const source = join(import.meta.dirname, '../bridge')

  // Node resolves no missing extension, and the image runs these files without a build.
  test('names the file in every relative import', async () => {
    const unnamed: string[] = []

    for await (const path of new Bun.Glob('**/*.ts').scan(source)) {
      const text = readFileSync(join(source, path), 'utf8')

      for (const [, specifier = ''] of text.matchAll(/from '(\.\.?\/[^']+)'/g)) {
        if (!existsSync(join(source, path, '..', specifier))) {
          unnamed.push(`${path}: ${specifier}`)
        }
      }
    }

    expect(unnamed).toEqual([])
  })

  test.skipIf(!nodeRunsTypeScript())('starts under Node as it is', () => {
    const main = Bun.spawnSync(['node', join(source, 'main.ts')])
    const lsp = Bun.spawnSync(['node', join(source, 'lsp/cli.ts')])

    expect(main.stderr.toString()).toContain('usage: shuttle-agent-bridge')
    expect(lsp.stderr.toString()).toContain('usage: shuttle-lsp')
  })
})
