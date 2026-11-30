import { Schema } from 'effect'

import type { EngineEnv } from '../env'
import { sandboxStub } from '../env'
import { readSandboxBinding, sandboxNameForSession } from './bind-sandbox'
import { prepareSessionSandbox, runSessionSetup } from './handoff'
import { shuttleModule } from './scope'

/**
 * Prepares the session's sandbox and reports each repository's setup on the session, once it is
 * bound. Preparing runs the setup; asking the sandbox again reads back what it reported, so the
 * report is the first run's whichever step got there first.
 */
export function createRunSetupEffect(env: EngineEnv, storage?: DurableObjectStorage) {
  return shuttleModule.effect({
    type: 'shuttle.runSetup',
    placement: 'local',
    input: Schema.Struct({}),
    execute: async (_input, ctx) => {
      const binding = await readSandboxBinding(storage, ctx.runId)
      const setup = binding?.environment?.setup ?? []

      if (binding === null || setup.length === 0) {
        return []
      }

      await prepareSessionSandbox(env, storage, ctx.runId, binding)

      const sandbox = sandboxStub(
        env,
        await sandboxNameForSession(env, storage, ctx.runId, binding.sandboxName),
      )

      const reports = await runSessionSetup(env, sandbox, ctx.runId, binding)

      return reports.map((report) =>
        shuttleModule.input('setup.ran', {
          repo: report.repo,
          status: report.status,
          exitCode: report.exitCode,
          note: report.note,
        }),
      )
    },
  })
}
