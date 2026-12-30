import { describe, expect, test } from 'bun:test'

import type { EnvironmentPort, SetupRequest } from '@shuttle/sandbox/environment'
import type { ExecOptions } from '@shuttle/sandbox/workspace'
import { typeIds } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import { SANDBOX_BINDING_KEY } from '../session/bind-sandbox'
import { repoRefJson } from '../session/json-object'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { githubRepo } from '../testing/repos'
import { createSandboxTools } from './sandbox'

const SECRET = 'cmd_s3cr3t_for_one_command'

function setup(environment: EnvironmentPort | undefined) {
  const execs: { command: string; options: ExecOptions | undefined }[] = []
  const setups: SetupRequest[] = []

  const sandbox = {
    ensureRepos: async () => ({ root: '/workspace/repos' }),
    hasWorktrees: async () => ({ here: true }),
    ensureWorktree: async () => ({ ok: true }),
    runSetup: async (_runId: string, request: SetupRequest) => {
      setups.push(request)
      return { status: 'ok', exitCode: 0, note: null }
    },
    exec: async (command: string, options?: ExecOptions) => {
      execs.push({ command, options })
      return { stdout: 'ok\n', stderr: '', exitCode: 0 }
    },
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, and the sandbox the calls the bash tool makes to one.
  const sandboxes = { getByName: () => sandbox } as unknown as EngineEnv['SANDBOX']

  const storage = memoryStorage([
    [
      SANDBOX_BINDING_KEY,
      {
        sandboxName: 'sb',
        repos: [repoRefJson(githubRepo('acme', 'shop'))],
        environment: { scope: 'team-1', setup: [], env: ['NPM_TOKEN'] },
      },
    ],
  ])

  const env = fakeEnv(
    environment === undefined
      ? { SANDBOX: sandboxes }
      : { SANDBOX: sandboxes, ENVIRONMENT: environment },
  )

  const tools = createSandboxTools(
    env,
    'o-org1-session_1',
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the bash tool reads and writes storage only by key, which the memory storage answers.
    storage as unknown as DurableObjectStorage,
  )

  const context = {
    runId: 'o-org1-session_1',
    threadId: 'thr_1',
    turn: 1,
    attributes: {},
    secrets: {},
    toolCallId: 'call_1',
    effectId: 'thr_1:tool_call_1',
    ids: typeIds,
    progress: () => Promise.resolve(),
  }

  return { tools, context, execs, setups, storage }
}

describe('a command in a session with an environment', () => {
  test('gets the values as its own environment, never in its command line or storage', async () => {
    const { tools, context, execs, storage } = setup({
      values: async ({ names }): Promise<Record<string, string>> =>
        names.includes('NPM_TOKEN') ? { NPM_TOKEN: SECRET } : {},
    })

    await tools.bash.handler({ command: 'npm whoami' }, context)

    expect(execs).toHaveLength(1)
    expect(execs[0]?.command).toBe('npm whoami')
    expect(execs[0]?.options?.env).toEqual({ NPM_TOKEN: SECRET })
    expect(JSON.stringify([...storage.values.values()])).not.toContain(SECRET)
  })

  test('gets no environment when the host has no port', async () => {
    const { tools, context, execs } = setup(undefined)

    await tools.bash.handler({ command: 'ls' }, context)

    expect(execs[0]?.options?.env).toBeUndefined()
  })
})

describe('a command that only waits', () => {
  test('never reaches the sandbox, and tells the agent to end its turn', async () => {
    const { tools, context, execs } = setup(undefined)

    const result = await tools.bash.handler({ command: 'sleep 180; echo waited' }, context)

    expect(execs).toHaveLength(0)
    expect(JSON.stringify(result)).toContain('end your turn')
  })
})
