import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { RepoTokenRequest } from '@shuttle/git/access'
import type { RepoRef } from '@shuttle/git/repo-ref'

import { ContainerWorkspace } from './container-workspace'
import type { SandboxHost } from './host'
import { fakeEnv } from './testing/fake-env'
import { worktreeRepoPath } from './workspace'

const RUN = 'o-orgA-session_1'

/** What a call rejects with; fails the test when the call succeeds. */
async function rejection(call: Promise<unknown>): Promise<Error> {
  try {
    await call
  } catch (error) {
    if (error instanceof Error) {
      return error
    }

    throw error
  }

  throw new Error('expected the call to fail')
}

const shop: RepoRef = {
  id: 'r1',
  dir: 'shop',
  label: 'acme/shop',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'github', owner: 'acme', name: 'shop', repositoryId: '42', installationId: 42 },
  store: null,
  hostRef: null,
}

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }

function run(script: string, cwd: string): string {
  const result = Bun.spawnSync(['bash', '-c', script], { cwd, env: gitEnv })

  if (result.exitCode !== 0) {
    throw new Error(`${script}: ${result.stderr.toString()}`)
  }

  return result.stdout.toString().trim()
}

/**
 * A sandbox whose /workspace is a temporary directory and whose "GitHub" is a local repository
 * with two commits on main, served over file:// in place of https://github.com/.
 */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'shuttle-repos-'))
  roots.push(root)

  const work = join(root, 'seed')
  mkdirSync(work, { recursive: true })
  writeFileSync(join(work, 'README.md'), 'first\n')
  run('git init -q -b main && git config user.email t@t && git config user.name t', work)
  run('git add -A && git commit -q -m first', work)
  const first = run('git rev-parse HEAD', work)
  writeFileSync(join(work, 'README.md'), 'second\n')
  run('git commit -q -am second', work)

  const origin = join(root, 'origin', 'acme', 'shop.git')
  mkdirSync(dirname(origin), { recursive: true })
  run(`git clone -q --bare ${work} ${origin}`, root)
  run('git config uploadpack.allowAnySHA1InWant true', origin)

  const at = (path: string) => path.replaceAll('/workspace', join(root, 'workspace'))

  const env = {
    ...gitEnv,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.file://${join(root, 'origin')}/.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/',
  }

  const host: SandboxHost = {
    async exec(argv) {
      // The workspace runs commands under `timeout`, which this machine may not have.
      const command = argv[0] === 'timeout' ? argv.slice(4) : argv
      const result = Bun.spawnSync(command.map(at), { cwd: root, env })

      return {
        output: async () => ({
          stdout: new Uint8Array(result.stdout).buffer,
          stderr: new Uint8Array(result.stderr).buffer,
          exitCode: result.exitCode,
        }),
      }
    },
    readFile: async (path) => readFileSync(at(path), 'utf8'),
    writeFile: async (path, content) => writeFileSync(at(path), content),
    readBytes: async (path) => new Uint8Array(readFileSync(at(path))),
    writeBytes: async (path, content) => writeFileSync(at(path), content),
    mkdir: async (path) => {
      mkdirSync(at(path), { recursive: true })
    },
  }

  const asked: RepoTokenRequest[] = []

  const workspace = new ContainerWorkspace(
    async () => host,
    fakeEnv({
      GIT_ACCESS: {
        repoToken: async (request) => {
          asked.push(request)
          return 'read-token'
        },
      },
    }),
  )

  return { root, at, first, workspace, asked }
}

describe('repositories in a container workspace', () => {
  test('a clone asks for a read token for that repository, on the run', async () => {
    const box = sandbox()

    await box.workspace.ensureRepos(RUN, [shop])

    expect(box.asked).toEqual([{ runId: RUN, repo: shop, access: 'read' }])
    expect(readFileSync(box.at('/workspace/repos/shop/README.md'), 'utf8')).toBe('second\n')
  })

  test('a base sha checks out exactly that commit while the branch has moved past it', async () => {
    const box = sandbox()

    await box.workspace.ensureRepos(RUN, [shop], { r1: box.first })
    await box.workspace.ensureWorktree(RUN, [shop])

    const worktree = box.at(worktreeRepoPath(RUN, 'shop'))

    expect(run('git rev-parse HEAD', worktree)).toBe(box.first)
    expect(readFileSync(join(worktree, 'README.md'), 'utf8')).toBe('first\n')
  })

  test('a base sha the repository does not hold fails', async () => {
    const box = sandbox()
    const missing = 'f'.repeat(40)

    expect(
      (await rejection(box.workspace.ensureRepos(RUN, [shop], { r1: missing }))).message,
    ).toContain(`acme/shop has no commit ${missing}`)
  })

  test("worktrees are made only for the session's repositories", async () => {
    const box = sandbox()

    // Another session's repository is checked out in the same sandbox.
    mkdirSync(box.at('/workspace/repos/other'), { recursive: true })

    await box.workspace.ensureRepos(RUN, [shop])
    const worktree = await box.workspace.ensureWorktree(RUN, [shop])

    expect(worktree.repoDirs.map((dir) => dir.name)).toEqual(['shop'])
  })
})
