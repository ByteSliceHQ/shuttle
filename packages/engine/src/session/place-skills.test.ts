import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import {
  defineSkillBundle,
  skillsRoot,
  type PlacedFile,
  type SkillBundle,
} from '@shuttle/sandbox/skills'
import type { EventInput, RunState } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import { resolveHost } from '../ports/host'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { SANDBOX_BINDING_KEY } from './bind-sandbox'
import {
  placeAndReportSkills,
  readSessionSkills,
  refreshAndReportSkills,
  refreshSessionSkills,
  type SkillsRefresh,
} from './place-skills'

const ORG = 'orgB0000000000000000000000000000'

const skill = (description: string) => ({ 'SKILL.md': `---\ndescription: ${description}\n---\n` })

const house = defineSkillBundle('house', { style: skill('How this team writes code.') })
const more = defineSkillBundle('more', { testing: skill('How to test.') })

const placedStyle = (runId: string) => ({
  name: 'house:style',
  description: 'How this team writes code.',
  bundle: 'house',
  path: `${skillsRoot(runId)}/house/skills/style`,
})

/** A session with a sandbox bound, on a host whose skills port answers `bundles()`. */
function session(name: string, bundles?: () => readonly SkillBundle[], bound = true) {
  const runId = scopedRunId(ORG, name)
  const placed: string[][] = []

  const sandbox = {
    ensureRepos: async () => ({ root: '/workspace/repos' }),
    hasWorktrees: async () => ({ here: true }),
    ensureWorktree: async () => ({ ok: true }),
    placeFiles: async (_root: string, files: readonly PlacedFile[]) => {
      placed.push(files.map((file) => file.path))

      return { ok: true as const }
    },
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, and the sandbox the calls that preparing a session with no repositories and placing its skills make.
  const sandboxes = { getByName: () => sandbox } as unknown as EngineEnv['SANDBOX']

  const kept = memoryStorage(
    bound ? [[SANDBOX_BINDING_KEY, { sandboxName: `sb-${name}`, repos: [] }]] : [],
  )

  const { env } = resolveHost({
    env: fakeEnv({ SANDBOX: sandboxes }),
    ports: bundles === undefined ? {} : { skills: { bundles: async () => bundles() } },
  })

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: a session's skills and its binding are read and written by key, which the memory storage answers.
  const storage = kept as unknown as DurableObjectStorage

  return { runId, env, storage, placed, sandboxName: `sb-${name}` }
}

describe("a session's skills, once its sandbox is bound", () => {
  test('are placed and said on the session', async () => {
    const { runId, env, storage, placed, sandboxName } = session('report', () => [house])

    expect(await placeAndReportSkills(env, storage, runId)).toMatchObject([
      {
        type: 'shuttle.skills.placed',
        payload: {
          sandboxName,
          skills: [
            { name: 'house:style', description: 'How this team writes code.', bundle: 'house' },
          ],
          skipped: [],
        },
      },
    ])

    expect(placed).toHaveLength(1)

    expect(await readSessionSkills(env, storage, runId)).toEqual({
      sandboxName,
      skills: [placedStyle(runId)],
      skipped: [],
    })
  })

  test('are not asked for, and no sandbox is prepared, on a host with no skills port', async () => {
    const { runId, env, storage, placed } = session('no-port')

    expect(await placeAndReportSkills(env, storage, runId)).toEqual([])
    expect(placed).toEqual([])
  })

  test('are none for a session that has bound no sandbox', async () => {
    const { runId, env, storage } = session('unbound', () => [house], false)

    expect(await placeAndReportSkills(env, storage, runId)).toEqual([])

    expect(await readSessionSkills(env, storage, runId)).toEqual({
      sandboxName: null,
      skills: [],
      skipped: [],
    })

    expect(await refreshSessionSkills(env, storage, runId)).toEqual({
      sandboxName: null,
      skills: [],
      skipped: [],
      changed: false,
      failed: null,
    })
  })
})

describe("asking for a running session's skills anew", () => {
  test('places what the host answers now, though its sandbox is already prepared', async () => {
    let bundles: readonly SkillBundle[] = [house]
    const { runId, env, storage, placed, sandboxName } = session('refresh', () => bundles)

    await placeAndReportSkills(env, storage, runId)

    bundles = [house, more]

    // Preparing again does nothing: the sandbox was prepared for this session already.
    await placeAndReportSkills(env, storage, runId)

    expect(placed).toHaveLength(1)

    const refreshed = await refreshSessionSkills(env, storage, runId)

    expect(refreshed).toMatchObject({ sandboxName, changed: true, failed: null })

    expect(refreshed.skills.map((placedSkill) => placedSkill.name)).toEqual([
      'house:style',
      'more:testing',
    ])

    expect(placed).toHaveLength(2)
    expect((await refreshSessionSkills(env, storage, runId)).changed).toBe(false)
    expect(placed).toHaveLength(2)
  })

  test('is said on the session when the skills changed, as whoever asked, and not otherwise', async () => {
    const signalled: { events: readonly EventInput[]; wake: string | undefined }[] = []

    const run = (refresh: SkillsRefresh) => ({
      refreshSkills: async () => refresh,
      signal: async (events: readonly EventInput[], options?: { wake?: 'await' | 'schedule' }) => {
        signalled.push({ events, wake: options?.wake })

        // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the run's state is not read by what is under test.
        return {} as unknown as RunState
      },
    })

    const changed: SkillsRefresh = {
      sandboxName: 'sb',
      skills: [placedStyle('run')],
      skipped: ['bad:x: not a name a skill may have'],
      changed: true,
      failed: null,
    }

    expect(await refreshAndReportSkills(run(changed), 'user_1')).toEqual(changed)

    expect(signalled).toMatchObject([
      {
        wake: 'schedule',
        events: [
          {
            type: 'shuttle.skills.placed',
            origin: { type: 'external', actorId: 'user_1' },
            payload: {
              sandboxName: 'sb',
              skills: [
                { name: 'house:style', description: 'How this team writes code.', bundle: 'house' },
              ],
              skipped: ['bad:x: not a name a skill may have'],
            },
          },
        ],
      },
    ])

    await refreshAndReportSkills(run({ ...changed, changed: false }), 'user_1')
    await refreshAndReportSkills(run({ ...changed, failed: 'down', changed: false }), 'user_1')

    expect(signalled).toHaveLength(1)
  })
})
