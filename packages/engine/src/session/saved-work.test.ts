import { describe, expect, test } from 'bun:test'

import type { RepoRef } from '@shuttle/core/repo-ref'
import type { JsonValue } from '@swirls/looms/core'

import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { SANDBOX_BINDING_KEY } from './bind-sandbox'
import { SANDBOX_HOME_KEY } from './handoff'
import { confirmWorkSaved } from './saved-work'

const RUN = 'o-org1-session_1'
const MACHINE = 'user:org1:user_1'

const repo = (dir: string) =>
  ({
    id: `r_${dir}`,
    label: dir,
    private: true,
    hostRef: null,
    dir,
    defaultBranch: 'main',
    origin: { kind: 'store' },
    store: { repoName: dir },
  }) satisfies RepoRef

function world(options: {
  readonly home?: string
  readonly repos?: ReturnType<typeof repo>[]
  /** What is in the session's directory. */
  readonly entries?: readonly string[]
  readonly snapshot?: (dir: string) => Promise<{ snapshot: object | null }>
  /** What a repository has that no save holds. */
  readonly left?: readonly string[]
}) {
  const asked: string[] = []
  const values: [string, JsonValue][] = []

  if (options.home !== undefined) {
    values.push([SANDBOX_HOME_KEY, options.home])
  }

  if (options.repos !== undefined) {
    values.push([SANDBOX_BINDING_KEY, { sandboxName: MACHINE, repos: options.repos }])
  }

  const env = fakeEnv({
    SHUTTLE_WORKSPACE_MODE: 'archil',
    // SAFETY: saving a session's work asks its sandbox only for these two.
    SANDBOX: {
      getByName: () => ({
        snapshotSession: async (_runId: string, target: RepoRef) => {
          asked.push(target.dir)

          return options.snapshot === undefined
            ? { snapshot: { head: 'shuttle/x', snapshotSha: 'abc' } }
            : options.snapshot(target.dir)
        },
        leftBehind: async (_runId: string, _repo: RepoRef, moved: boolean) => ({
          left: moved ? (options.left ?? []).slice(0, 1) : (options.left ?? []),
        }),
      }),
    } as never,
  })

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: saving reads and writes storage only by key, which the memory storage answers.
  const storage = memoryStorage(values) as unknown as DurableObjectStorage

  return {
    asked,
    confirm: (activity: 'idle' | 'working' | null = 'idle', saving = false) =>
      confirmWorkSaved(
        env,
        storage,
        RUN,
        { sandboxName: MACHINE, entries: options.entries ?? ['web'] },
        activity === null ? null : { activity, tail: 7, saving },
      ),
  }
}

describe("confirming a session's work is saved", () => {
  test('saves every repository now and says how far the session had got', async () => {
    const { asked, confirm } = world({ home: MACHINE, repos: [repo('web'), repo('api')] })

    expect(await confirm()).toMatchObject({ saved: true, tail: 7 })
    expect(asked).toEqual(['web', 'api'])
  })

  test('is a no while the session is still saving, and only where it works', async () => {
    const here = world({ home: MACHINE, repos: [repo('web')] })
    const moved = world({ home: 'user:org1:user_2', repos: [repo('web')] })

    expect(await here.confirm('idle', true)).toMatchObject({ saved: false })
    expect(here.asked).toEqual([])
    expect(await moved.confirm('idle', true)).toMatchObject({ saved: true })
  })

  test('a session that moved away left only an old copy', async () => {
    const { asked, confirm } = world({ home: 'user:org1:user_2', repos: [repo('web')] })

    expect(await confirm()).toMatchObject({ saved: true, tail: 7 })
    expect(asked).toEqual([])
  })

  test('is a no when a repository has something no save holds, moved away or not', async () => {
    const left = ['a stash', 'the branch feature']
    const here = world({ home: MACHINE, repos: [repo('web')], left })
    const moved = world({ home: 'user:org1:user_2', repos: [repo('web')], left })

    expect(await here.confirm()).toEqual({
      saved: false,
      why: 'Shuttle does not save a stash, the branch feature.',
    })

    expect(await moved.confirm()).toEqual({ saved: false, why: 'Shuttle does not save a stash.' })
  })

  test('is a no when a repository could not be saved, or something else is there', async () => {
    const failing = world({
      home: MACHINE,
      repos: [repo('web')],
      snapshot: async () => {
        throw new Error('snapshot web: the git store refused it')
      },
    })

    const partial = world({
      home: MACHINE,
      repos: [repo('web'), repo('api')],
      entries: ['web', 'api', 'notes.md'],
      snapshot: async (dir) => ({
        snapshot: dir === 'web' ? { head: 'shuttle/x', snapshotSha: 'abc' } : null,
        why: 'absent',
      }),
    })

    expect(await failing.confirm()).toEqual({
      saved: false,
      why: 'snapshot web: the git store refused it',
    })

    expect(await partial.confirm()).toEqual({
      saved: false,
      why: 'Not in a repository Shuttle saves: api, notes.md.',
    })
  })

  test('is a no while it works, and when nothing is known of it', async () => {
    const working = world({ home: MACHINE, repos: [repo('web')] })

    expect(await working.confirm('working')).toEqual({ saved: false, why: 'It is working.' })
    expect(await working.confirm(null)).toMatchObject({ saved: false })
    expect(await world({ repos: [repo('web')] }).confirm()).toMatchObject({ saved: false })
    expect(await world({ home: MACHINE }).confirm()).toMatchObject({ saved: false })
    expect(working.asked).toEqual([])
  })
})
