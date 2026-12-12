import { expect, test } from 'bun:test'

import { z } from 'zod'

import type { AgentPolicy } from '@shuttle/api'
import type { EventInput } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import type { SessionAccess } from '../tenancy/access'
import { fakeEnv } from '../testing/fake-env'
import { serveShuttle, sessionApi } from './serve'

const RUN = 'o-org1-session_1'

function fixture(busy = false) {
  let policy: AgentPolicy = { mode: 'build', workerTurns: null }
  const signals: { runId: string; events: readonly EventInput[] }[] = []
  const deleted: string[] = []

  const access: SessionAccess = {
    ownerId: 'alice',
    memberIds: ['bob'],
    visibility: 'private',
  }

  const namespace = {
    getByName: (runId: string) => ({
      getAccess: async () => access,
      getAgentPolicy: async () => policy,
      setAgentPolicy: async (value: AgentPolicy) => {
        if (busy) {
          return null
        }

        policy = value
        return policy
      },
      signal: async (events: readonly EventInput[]) => {
        signals.push({ runId, events })
      },
    }),
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the fixture implements the access, policy and signal methods used by these routes.
  const LOOMS_RUN = namespace as unknown as EngineEnv['LOOMS_RUN']

  const serve = serveShuttle(
    {
      env: fakeEnv({
        LOOMS_RUN,
        SCRATCH_STORES: {
          of: () => null,
          ensure: async () => {},
          delete: async (id) => {
            deleted.push(id)
          },
        },
      }),
      ports: {
        identity: {
          resolve: async () => ({
            kind: 'person',
            actor: {
              userId: 'alice',
              orgId: 'org1',
              role: 'member',
              name: 'Alice',
              email: '',
            },
          }),
        },
      },
    },
    { modules: [sessionApi] },
  )

  return { serve, signals, deleted }
}

test('archive preserves saved work and restore reaches every private listing', async () => {
  const { serve, signals, deleted } = fixture()

  for (const action of ['archive', 'restore']) {
    const response = await serve(
      new Request(`http://host.test/sessions/${RUN}/${action}`, { method: 'POST' }),
    )

    expect(response?.status).toBe(200)

    expect(z.object({ archived: z.boolean() }).parse(await response?.json()).archived).toBe(
      action === 'archive',
    )
  }

  expect(deleted).toEqual([])

  expect(
    signals.map(({ runId, events }) => ({ runId, types: events.map((event) => event.type) })),
  ).toEqual([
    { runId: 'o-org1-member-alice-shuttle-workspace', types: ['workspace.session.archived'] },
    { runId: 'o-org1-member-bob-shuttle-workspace', types: ['workspace.session.archived'] },
    { runId: 'o-org1-member-alice-shuttle-workspace', types: ['workspace.session.restored'] },
    { runId: 'o-org1-member-bob-shuttle-workspace', types: ['workspace.session.restored'] },
  ])
})

test('agent permissions survive a new request, validate limits and cannot change mid-turn', async () => {
  const url = 'http://host.test/sessions/' + RUN + '/agent-policy'
  const { serve } = fixture()

  const put = (workerTurns: number) =>
    new Request(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: { mode: 'review', workerTurns } }),
    })

  expect((await serve(put(0)))?.status).toBe(400)
  expect((await serve(put(61)))?.status).toBe(400)
  expect((await serve(put(5)))?.status).toBe(200)
  const current = await serve(new Request(url))
  expect(await current?.json()).toEqual({ mode: 'review', workerTurns: 5 })
  expect((await fixture(true).serve(put(5)))?.status).toBe(409)
})
