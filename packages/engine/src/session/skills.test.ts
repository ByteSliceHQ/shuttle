import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import {
  defineSkillBundle,
  skillsRoot,
  type PlacedFile,
  type SkillBundle,
  type SkillsRequest,
} from '@shuttle/sandbox/skills'

import { resolveHost } from '../ports/host'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { placedSkills, placedSkillsKey, placeSessionSkills, sessionSkills } from './skills'

const ORG = 'orgA0000000000000000000000000000'
const RUN = scopedRunId(ORG, 'session-1')
const SANDBOX = 'sandbox-a'

const skill = (description: string) => ({ 'SKILL.md': `---\ndescription: ${description}\n---\n` })

const house = defineSkillBundle('house', { style: skill('How this team writes code.') })

const storage = () => memoryStorage()

function sandbox() {
  const placed: { root: string; paths: string[] }[] = []

  return {
    placed,
    placeFiles: async (root: string, files: readonly PlacedFile[]) => {
      placed.push({ root, paths: files.map((file) => file.path) })

      return { ok: true as const }
    },
  }
}

/** A host whose skills port answers `bundles()`, and what it was asked with. */
function host(bundles: () => readonly SkillBundle[]) {
  const asked: SkillsRequest[] = []

  const { env } = resolveHost({
    env: fakeEnv(),
    ports: {
      skills: {
        bundles: async (request) => {
          asked.push(request)

          return bundles()
        },
      },
    },
  })

  return { env, asked }
}

const binding = {
  environment: { scope: 'business-7', setup: [], env: [] },
  session: { threadId: 'thread-1', hostMetadata: { kind: 'build' } },
}

describe("a session's skills", () => {
  test('are asked for with what the host knows the session by, and placed in its folder', async () => {
    const { env, asked } = host(() => [house])
    const kept = storage()
    const box = sandbox()

    const placement = await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)

    expect(asked).toEqual([
      { runId: RUN, orgId: ORG, scope: 'business-7', metadata: { kind: 'build' } },
    ])

    expect(box.placed).toEqual([
      {
        root: skillsRoot(RUN),
        paths: ['house/skills/style/SKILL.md', 'house/.claude-plugin/plugin.json', 'INDEX.md'],
      },
    ])

    expect(placement).toEqual({
      skills: [
        {
          name: 'house:style',
          description: 'How this team writes code.',
          bundle: 'house',
          path: `${skillsRoot(RUN)}/house/skills/style`,
        },
      ],
      skipped: [],
      changed: true,
      failed: null,
    })

    expect(await sessionSkills(kept, RUN, SANDBOX)).toEqual(placement.skills)
    expect(await sessionSkills(kept, RUN, 'another-sandbox')).toEqual([])
  })

  test('are written again only when they change, and once more in a sandbox new to the session', async () => {
    let bundles: readonly SkillBundle[] = [house]
    const { env } = host(() => bundles)
    const kept = storage()
    const box = sandbox()

    await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)

    expect((await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)).changed).toBe(false)
    expect(box.placed).toHaveLength(1)

    bundles = [house, defineSkillBundle('more', { testing: skill('How to test.') })]

    const again = await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)

    expect(again.skills.map((placed) => placed.name)).toEqual(['house:style', 'more:testing'])
    expect(again.changed).toBe(true)
    expect(box.placed).toHaveLength(2)

    await placeSessionSkills(env, kept, box, 'sandbox-b', RUN, binding)

    expect(box.placed).toHaveLength(3)

    // The machine was deleted since, and the skills with it.
    await placeSessionSkills(env, kept, box, 'sandbox-b', RUN, binding, true)

    expect(box.placed).toHaveLength(4)

    expect([...kept.values.keys()]).toEqual([
      placedSkillsKey(SANDBOX),
      placedSkillsKey('sandbox-b'),
    ])
  })

  test('are cleared from the sandbox when the host stops giving any', async () => {
    let bundles: readonly SkillBundle[] = [house]
    const { env } = host(() => bundles)
    const kept = storage()
    const box = sandbox()

    await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)

    bundles = []

    expect(await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)).toEqual({
      skills: [],
      skipped: [],
      changed: true,
      failed: null,
    })

    expect(box.placed.at(-1)).toEqual({ root: skillsRoot(RUN), paths: [] })
  })

  test('never fail a session: a host or sandbox that fails leaves what was there', async () => {
    let fail = false

    const { env } = host(() => {
      if (fail) {
        throw new Error('the registry is down')
      }

      return [house]
    })

    const kept = storage()
    const box = sandbox()
    const first = await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)

    fail = true

    expect(await placeSessionSkills(env, kept, box, SANDBOX, RUN, binding)).toEqual({
      ...first,
      changed: false,
      failed: 'the registry is down',
    })

    const broken = {
      placeFiles: async (): Promise<{ ok: true }> => {
        throw new Error('the sandbox is gone')
      },
    }

    fail = false

    expect(await placeSessionSkills(env, storage(), broken, SANDBOX, RUN, binding)).toEqual({
      skills: [],
      skipped: [],
      changed: false,
      failed: 'the sandbox is gone',
    })
  })

  test('record what the host offered that could not be placed', async () => {
    const { env } = host(() => [
      house,
      { name: 'bad', skills: [{ name: '../up', description: 'x', files: [] }] },
    ])

    const kept = storage()
    const placement = await placeSessionSkills(env, kept, sandbox(), SANDBOX, RUN, binding)

    expect(placement.skipped).toEqual(['bad:../up: not a name a skill may have'])

    expect(await placedSkills(kept, RUN, SANDBOX)).toEqual({
      skills: placement.skills,
      skipped: placement.skipped,
    })
  })

  test('are none, and nothing is asked or written, on a host with no skills port', async () => {
    const box = sandbox()

    expect(await placeSessionSkills(fakeEnv(), storage(), box, SANDBOX, RUN, binding)).toEqual({
      skills: [],
      skipped: [],
      changed: false,
      failed: null,
    })

    expect(box.placed).toEqual([])
  })
})
