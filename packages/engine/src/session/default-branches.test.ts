import { expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import type { ExecOptions } from '@shuttle/sandbox/workspace'
import type { JsonValue } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import { fakeEnv } from '../testing/fake-env'
import { githubRepo } from '../testing/repos'
import { SANDBOX_BINDING_KEY, type SandboxBinding } from './bind-sandbox'
import { refreshDefaultBranches } from './default-branches'

const glue = githubRepo('acme', 'glue')
const tape = githubRepo('acme', 'tape')

/** A sandbox that fetches one repository and is refused the other. */
function world() {
  const ran: { readonly command: string; readonly options: ExecOptions | undefined }[] = []

  const sandbox = {
    ensureRepos: async () => ({ root: '/workspace' }),
    hasWorktrees: async () => ({ here: true }),
    ensureWorktree: async () => ({ root: '/workspace', repoDirs: [] }),
    exec: async (command: string, options?: ExecOptions) => {
      ran.push({ command, options })

      return options?.cwd?.endsWith(`/${tape.dir}`) === true
        ? { stdout: '', stderr: 'fatal: no such repository\n', exitCode: 128 }
        : { stdout: 'abc123\n', stderr: '', exitCode: 0 }
    },
  }

  // SAFETY: the code under test only calls `getByName(name)` and the sandbox methods above.
  const namespace: EngineEnv['SANDBOX'] = { getByName: () => sandbox } as never

  const env: EngineEnv = {
    ...fakeEnv({ SANDBOX: namespace }),
    GIT_ACCESS: { repoToken: async ({ repo }) => `secret-for-${repo.dir}` },
  }

  return { env, ran }
}

/** What the session's storage holds in these tests: its binding, and what setting up writes. */
type StoredValue = JsonValue | SandboxBinding

/** Storage that holds a binding to `repos`, as a session's own does once it has worked. */
function bound(repos: readonly (typeof glue)[]): DurableObjectStorage {
  const values = new Map<string, StoredValue>([
    [SANDBOX_BINDING_KEY, { sandboxName: 'box', repos }],
  ])

  const fake = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: StoredValue) => {
      values.set(key, value)
    },
    delete: async (key: string) => values.delete(key),
  }

  // SAFETY: the code under test only calls these methods, each with a single key.
  return fake as DurableObjectStorage
}

test("each repository is fetched with its own credential, which is in no command, and one that fails keeps the others'", async () => {
  const { env, ran } = world()
  const runId = scopedRunId('org1', 'session_refresh')

  expect(await refreshDefaultBranches(env, bound([glue, tape]), runId)).toEqual({
    refreshed: [{ repo: glue.id, branch: 'main', sha: 'abc123' }],
    failed: [{ repo: tape.id, branch: 'main', reason: 'fatal: no such repository' }],
  })

  const fetches = ran.filter(({ command }) => command.includes('git fetch'))

  expect(fetches).toHaveLength(2)

  for (const { command, options } of fetches) {
    expect(command).not.toContain('secret')
    expect(Object.keys(options?.env ?? {})).not.toEqual([])
  }
})

test('a session with nothing linked has nothing to fetch', async () => {
  const { env, ran } = world()

  expect(
    await refreshDefaultBranches(env, bound([]), scopedRunId('org1', 'session_empty')),
  ).toEqual({ refreshed: [], failed: [] })

  expect(ran).toEqual([])
})
