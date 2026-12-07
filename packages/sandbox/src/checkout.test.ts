import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  quietGitEnv,
  runSync,
  serveGit,
  type GitServer,
} from '@shuttle/git/store/testing/smart-http'

import { ensureArchilSandbox, hostSandboxRequest, type ArchilSandboxSpec } from './archil'
import { archilHost } from './archil-host'
import { CheckoutError, checkoutRepos, type CheckoutRepo } from './checkout'
import type { SandboxHost } from './host'
import { failureOf } from './test-failure'
import { FakeArchil } from './testing/archil-fake'

/** A sandbox a host runs on its own Archil key, as the fake creates it. */
const ARCHIL_SANDBOX: ArchilSandboxSpec = {
  image: { kind: 'reference', reference: `registry.example.com/sandbox@sha256:${'a'.repeat(64)}` },
  vcpuCount: 2,
  memoryMib: 4096,
  egress: { default: 'allow' },
  labels: {},
  maxTtlSeconds: 3600,
  idleTtlSeconds: 600,
  onTimeout: 'delete',
}

const roots: string[] = []
const servers: GitServer[] = []

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop()
  }

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))

  roots.push(dir)

  return dir
}

/**
 * A sandbox whose /workspace is a temporary directory. Commands run for real, with the
 * environment they were given and nothing else of this machine's git config.
 */
function sandbox() {
  const root = tempDir('shuttle-checkout-')
  const at = (path: string) => path.replaceAll('/workspace', join(root, 'workspace'))

  mkdirSync(join(root, 'workspace'), { recursive: true })

  const host: SandboxHost = {
    async exec(argv, options) {
      // Commands come wrapped in `timeout`, which this machine may not have.
      const command = argv[0] === 'timeout' ? argv.slice(4) : argv

      // Run without blocking: the git server these tests clone from answers in this process.
      const process = Bun.spawn(command.map(at), {
        cwd: root,
        env: { ...quietGitEnv(root), ...options?.env },
        stdout: 'pipe',
        stderr: 'pipe',
      })

      const output = Promise.all([
        new Response(process.stdout).arrayBuffer(),
        new Response(process.stderr).arrayBuffer(),
        process.exited,
      ]).then(([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode }))

      return { output: () => output }
    },
    readFile: async (path) => readFileSync(at(path), 'utf8'),
    writeFile: async (path, content) => writeFileSync(at(path), content),
    readBytes: async (path) => new Uint8Array(readFileSync(at(path))),
    writeBytes: async (path, content) => writeFileSync(at(path), content),
    mkdir: async (path) => {
      mkdirSync(at(path), { recursive: true })
    },
  }

  return { root, at, host }
}

/** A served repository with two commits on main and a `feature` branch off the first. */
function served(token = 'test-token', onRequest?: (path: string) => void) {
  const server = serveGit(token, { onRequest })

  servers.push(server)

  const bare = server.create('acme/shop')
  const work = tempDir('shuttle-seed-')

  const git = (...args: string[]) =>
    runSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], work, work)

  git('init', '-q', '-b', 'main')
  writeFileSync(join(work, 'README.md'), 'first\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  const first = git('rev-parse', 'HEAD')
  writeFileSync(join(work, 'README.md'), 'second\n')
  git('commit', '-q', '-am', 'second')
  const second = git('rev-parse', 'HEAD')
  git('branch', 'feature', first)
  git('push', '-q', bare, 'main', 'feature')

  const repo = (overrides: Partial<CheckoutRepo> = {}): CheckoutRepo => ({
    url: server.url('acme/shop'),
    headers: { Authorization: `Bearer ${token}` },
    branch: 'main',
    commit: null,
    path: 'repos/shop',
    depth: 'shallow',
    submodules: false,
    lfs: false,
    ...overrides,
  })

  return { server, bare, first, second, repo }
}

describe('checkoutRepos', () => {
  test("checks out a branch's head at the path asked for, and says which commit", async () => {
    const box = sandbox()
    const origin = served()

    const [done] = await checkoutRepos(box.host, [origin.repo()])

    expect(done).toEqual({ path: '/workspace/repos/shop', commit: origin.second })
    expect(readFileSync(box.at('/workspace/repos/shop/README.md'), 'utf8')).toBe('second\n')
  })

  test('checks out a commit on a named branch, and a commit detached', async () => {
    const box = sandbox()
    const origin = served()

    await checkoutRepos(box.host, [
      origin.repo({ commit: origin.first }),
      origin.repo({ branch: null, commit: origin.first, path: 'detached' }),
    ])

    const branchOf = (dir: string) =>
      runSync(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], box.at(dir), box.root)

    expect(runSync(['git', 'rev-parse', 'HEAD'], box.at('/workspace/repos/shop'), box.root)).toBe(
      origin.first,
    )

    expect(branchOf('/workspace/repos/shop')).toBe('main')
    expect(branchOf('/workspace/detached')).toBe('HEAD')
  })

  test('a checkout already there is fetched into and moved, not cloned again', async () => {
    const box = sandbox()
    const origin = served()

    await checkoutRepos(box.host, [origin.repo({ commit: origin.first })])
    writeFileSync(box.at('/workspace/repos/shop/kept.txt'), 'kept\n')
    await checkoutRepos(box.host, [origin.repo({ branch: 'feature' })])

    expect(existsSync(box.at('/workspace/repos/shop/kept.txt'))).toBe(true)

    expect(runSync(['git', 'rev-parse', 'HEAD'], box.at('/workspace/repos/shop'), box.root)).toBe(
      origin.first,
    )
  })

  test('a full checkout has the whole history, a shallow one only its commit', async () => {
    const box = sandbox()
    const origin = served()

    await checkoutRepos(box.host, [
      origin.repo({ path: 'shallow' }),
      origin.repo({ path: 'full', depth: 'full' }),
    ])

    const count = (dir: string) =>
      runSync(['git', 'rev-list', '--count', 'HEAD'], box.at(dir), box.root)

    expect(count('/workspace/shallow')).toBe('1')
    expect(count('/workspace/full')).toBe('2')
  })

  test('a commit the repository does not have fails by name', async () => {
    const box = sandbox()
    const origin = served()
    const missing = 'f'.repeat(40)

    const failed = await checkoutRepos(box.host, [origin.repo({ commit: missing })]).catch(
      (cause: unknown) => cause,
    )

    expect(failed).toBeInstanceOf(CheckoutError)
    expect(failed instanceof CheckoutError && failed.missingCommit).toBe(missing)
  })

  test('the credential is what lets it in: without it the server refuses', async () => {
    const box = sandbox()
    const origin = served()

    expect(await failureOf(checkoutRepos(box.host, [origin.repo({ headers: {} })]))).toContain(
      'Could not check out /workspace/repos/shop',
    )

    expect(origin.server.requests.some((request) => !request.authorized)).toBe(true)
  })

  test('refuses a path that is absolute or climbs out of the root', async () => {
    const box = sandbox()
    const origin = served()

    expect(await failureOf(checkoutRepos(box.host, [origin.repo({ path: '/etc' })]))).toContain(
      'relative',
    )

    expect(
      await failureOf(checkoutRepos(box.host, [origin.repo({ path: 'a/../../b' })])),
    ).toContain('relative')
  })

  test("no credential is in the machine's process list or the checkout's git config during a clone", async () => {
    const token = `secret-${crypto.randomUUID()}`
    const box = sandbox()
    const seen: string[] = []

    const origin = served(token, () => {
      // The clone is waiting on this request, so its processes are running now.
      seen.push(Bun.spawnSync(['ps', '-axww', '-o', 'args=']).stdout.toString())

      for (const config of [
        '/workspace/repos/shop.cloning/.git/config',
        '/workspace/repos/shop/.git/config',
      ]) {
        if (existsSync(box.at(config))) {
          seen.push(readFileSync(box.at(config), 'utf8'))
        }
      }
    })

    await checkoutRepos(box.host, [origin.repo()])

    const config = readFileSync(box.at('/workspace/repos/shop/.git/config'), 'utf8')

    // The clone itself was in the list, URL and all: only the credential is missing.
    expect(
      seen.some((snapshot) =>
        snapshot.includes(`clone -q --depth 1 --branch main ${origin.server.url('acme/shop')}`),
      ),
    ).toBe(true)

    expect(seen.filter((snapshot) => snapshot.includes(token))).toEqual([])
    expect(config).not.toContain(token)
    expect(config).toContain(`url = ${origin.server.url('acme/shop')}`)
  })
})

describe('checkoutRepos on an Archil sandbox', () => {
  test("no credential is in the command Archil is sent, the machine's process list, or the git config", async () => {
    const token = `secret-${crypto.randomUUID()}`
    const root = tempDir('shuttle-archil-checkout-')
    const seen: string[] = []

    // The fake runs commands under `timeout`, as the sandbox image has it; this machine may not.
    const bin = tempDir('shuttle-bin-')
    const path = Bun.env.PATH

    writeFileSync(join(bin, 'timeout'), '#!/bin/sh\nshift 3\nexec "$@"\n', { mode: 0o755 })

    if (Bun.spawnSync(['sh', '-c', 'command -v timeout']).exitCode !== 0) {
      Bun.env.PATH = `${bin}:${path ?? ''}`
    }

    try {
      const origin = served(token, () => {
        seen.push(Bun.spawnSync(['ps', '-axww', '-o', 'args=']).stdout.toString())

        for (const config of [
          `${root}/repos/shop.cloning/.git/config`,
          `${root}/repos/shop/.git/config`,
        ]) {
          if (existsSync(config)) {
            seen.push(readFileSync(config, 'utf8'))
          }
        }
      })

      const fake = new FakeArchil()
      const client = fake.client()

      const machine = await ensureArchilSandbox(
        client,
        hostSandboxRequest(ARCHIL_SANDBOX, 'run:checkout'),
        1,
      )

      const processes = client.processes(machine.id)
      const sent: string[] = []

      const host = archilHost(
        {
          run: async (command, options) => {
            sent.push(command, JSON.stringify(Object.keys(options?.env ?? {})))

            return processes.run(command, options)
          },
          attach: (processId, options) => processes.attach(processId, options),
        },
        { personal: false },
      )

      const [done] = await checkoutRepos(host, [origin.repo()], { root })

      expect(done?.commit).toBe(origin.second)
      expect(sent.some((command) => command.includes(origin.server.url('acme/shop')))).toBe(true)
      expect(sent.filter((command) => command.includes(token))).toEqual([])
      expect(seen.filter((snapshot) => snapshot.includes(token))).toEqual([])
      expect(readFileSync(`${root}/repos/shop/.git/config`, 'utf8')).not.toContain(token)
      expect(origin.server.requests.every((request) => request.authorized)).toBe(true)
    } finally {
      Bun.env.PATH = path
    }
  })
})
