import { describe, expect, test } from 'bun:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { z } from 'zod'

import { agent, defineAgent } from '@swirls/looms/agent'
import { approval } from '@swirls/looms/approval'
import type { JsonValue } from '@swirls/looms/core'
import { createLooms } from '@swirls/looms/runtime'

import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { STUB_TEAMS } from '../testing/stub-team'
import { deriveActivityFromRunState } from '../workspace/activity-state'
import type { SessionActivity } from '../workspace/scope'
import { SANDBOX_BINDING_KEY } from './bind-sandbox'
import { LAST_SNAPSHOT_KEY, PENDING_PLACEMENT_KEY, SANDBOX_HOME_KEY } from './handoff'
import { codingSession, shuttleSession } from './module'
import { isSavingWork } from './saved-work'
import { requestSave } from './signals'

const MACHINE = 'user:org1:user_1'
const Input = z.object({ text: z.string().optional() })

const idleAgent = (name: string) =>
  defineAgent({
    name,
    input: Input,
    instructions: 'Answer.',
    conversational: true,
    runTurn: () => ({ message: { role: 'assistant', content: 'ok' }, done: true }),
  })

/** A session at rest, whose sandbox answers a save with `snapshot`. */
async function session(
  snapshot: () => Promise<{ snapshot: object | null }>,
  options: { readonly pending?: boolean; readonly activity?: SessionActivity } = {},
) {
  const values: [string, JsonValue][] = [
    [SANDBOX_HOME_KEY, MACHINE],
    [SANDBOX_BINDING_KEY, { sandboxName: MACHINE, repos: [] }],
  ]

  if (options.pending === true) {
    values.push([PENDING_PLACEMENT_KEY, { placement: null }])
  }

  const storage = memoryStorage(values)

  const env = fakeEnv({
    SHUTTLE_WORKSPACE_MODE: 'archil',
    // SAFETY: saving asks a sandbox only for snapshots. A move asks it for more, and fails here.
    SANDBOX: { getByName: () => ({ snapshotSession: snapshot }) } as never,
    // SAFETY: the save asks its own run only what it is doing.
    LOOMS_RUN: {
      getByName: () => ({
        getSessionActivitySnapshot: async () => ({ activity: options.activity ?? 'idle', tail: 1 }),
      }),
    } as never,
  })

  const looms = createLooms({
    modules: [
      agent({ definitions: ['lead', 'worker', 'aside', 'reflector'].map(idleAgent) }),
      approval(),
      shuttleSession({
        teams: STUB_TEAMS,
        definitions: [codingSession],
        env,
        // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the session reads and writes storage only by key, which the memory storage answers.
        storage: storage as unknown as DurableObjectStorage,
      }),
    ],
  })

  const { runId } = await looms.launch(codingSession, {
    goal: 'Add a page',
    lessons: [],
    playbookVersion: 0,
  })

  const seen = async (type: string) => {
    for (let tries = 0; tries < 150; tries++) {
      const found = (await looms.getEvents(runId)).find((event) => event.type === type)

      if (found !== undefined) {
        return found
      }

      await sleep(20)
    }

    throw new Error(`no ${type} on the session's log`)
  }

  await seen('agent.reply')

  return {
    storage,
    seen,
    save: () => looms.signal(runId, [requestSave({ seq: 7 })]),
    cancel: () => looms.cancel(runId),
    status: async () => {
      const run = await looms.getRun(runId)

      return run.threads[run.rootThreadId ?? '']?.status
    },
    types: async () => (await looms.getEvents(runId)).map((event) => event.type),
    activity: async () => deriveActivityFromRunState(await looms.getRun(runId)),
    saving: async () => isSavingWork(await looms.getRun(runId)),
  }
}

const works = async () => ({ snapshot: { head: 'shuttle/x', snapshotSha: 'abc' } })

describe("saving a session's work when it stops", () => {
  test('is recorded on the session', async () => {
    const { save, seen, storage } = await session(works)

    await save()

    expect((await seen('shuttle.work.saved')).payload).toEqual({ seq: 7, repos: ['demo'] })
    expect(storage.values.get(LAST_SNAPSHOT_KEY)).toMatchObject({ sandboxName: MACHINE })
  })

  test('is tried again when it fails, and the session is not working meanwhile', async () => {
    const { save, seen, types, activity, saving } = await session(async () => {
      throw new Error('the machine is starting')
    })

    expect(await saving()).toBe(false)

    await save()
    await seen('runtime.effect.retry.scheduled')

    expect(await types()).not.toContain('shuttle.work.save_failed')
    expect(await activity()).toBe('idle')
    expect(await saving()).toBe(true)
  })

  test('is not under way any more once the run has ended', async () => {
    const { save, seen, cancel, saving } = await session(async () => {
      throw new Error('the machine is starting')
    })

    await save()
    await seen('runtime.effect.retry.scheduled')
    expect(await saving()).toBe(true)

    await cancel()
    expect(await saving()).toBe(false)
  })

  test('is not tried again over a save that was never restored', async () => {
    const { save, seen, types, saving } = await session(async () => ({
      snapshot: null,
      why: 'fresh',
    }))

    await save()

    expect(JSON.stringify(await seen('shuttle.work.save_failed'))).toContain(
      'has not been restored',
    )

    expect(await types()).not.toContain('runtime.effect.retry.scheduled')
    expect(await saving()).toBe(false)
  })

  test('says so when the work has nowhere to be saved to, without trying again', async () => {
    const { save, seen, types, activity, status } = await session(async () => {
      // As it arrives from the sandbox's object: the class is gone.
      throw new Error('this repository has nowhere to keep session work')
    })

    await save()

    expect((await seen('shuttle.work.save_failed')).payload).toEqual({
      seq: 7,
      error: 'this repository has nowhere to keep session work',
    })

    expect(await types()).not.toContain('runtime.effect.retry.scheduled')
    expect(await types()).not.toContain('runtime.thread.failed')
    expect(await activity()).toBe('idle')
    expect(await status()).toBe('waiting')
  })

  test('makes a waiting move after the save, and says so when it could not', async () => {
    const { save, seen, storage } = await session(works, { pending: true })

    await save()
    await seen('shuttle.work.saved')
    await seen('shuttle.sandbox.move_failed')

    expect(storage.values.has(PENDING_PLACEMENT_KEY)).toBe(false)
  })

  test('leaves a waiting move for later when the session is working again', async () => {
    const { save, seen, storage, types } = await session(works, {
      pending: true,
      activity: 'working',
    })

    await save()
    await seen('shuttle.work.saved')

    expect(storage.values.has(PENDING_PLACEMENT_KEY)).toBe(true)
    expect(await types()).not.toContain('shuttle.sandbox.move_failed')
  })
})
