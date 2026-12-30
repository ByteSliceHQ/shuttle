import { expect, test } from 'bun:test'

import { z } from 'zod'

import type { AgentPolicy } from '@shuttle/api'
import type { EventInput, JsonValue } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import { sponsorCredentials, type CredentialPort } from '../ports/credentials'
import type { TeamInput } from '../team'
import type { SessionAccess } from '../tenancy/access'
import { fakeEnv } from '../testing/fake-env'
import { serveShuttle, sessionApi } from './serve'

const RUN = 'o-org1-session_1'

function fixture(
  busy = false,
  harnesses?: readonly ('codex' | 'claude-code')[],
  lockSessionDefaults = false,
  models: {
    readonly credentials?: CredentialPort
    readonly env?: Partial<EngineEnv>
  } = { env: { OPENROUTER_API_KEY: 'sk-or-deployment' } },
) {
  let policy: AgentPolicy = { mode: 'build', workerTurns: null }
  const signals: { runId: string; events: readonly EventInput[] }[] = []
  const deleted: string[] = []
  const changed: unknown[][] = []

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
      setHarness: async (harness: string) => {
        changed.push(['harness', harness])
        return { harness }
      },
      getLlmModel: async () => ({ model: 'any/model' }),
      setTeam: async (team: TeamInput) => {
        changed.push(['team', team])
        return { team }
      },
      setVendorModelChoice: async (harness: string) => {
        changed.push(['model', harness, runId])
      },
      getVendorModelChoices: async () => ({ choices: {} }),
    }),
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the fixture implements the access, policy and signal methods used by these routes.
  const LOOMS_RUN = namespace as unknown as EngineEnv['LOOMS_RUN']

  const serve = serveShuttle(
    {
      harnesses,
      lockSessionDefaults,
      env: fakeEnv({
        LOOMS_RUN,
        SCRATCH_STORES: {
          of: () => null,
          ensure: async () => {},
          delete: async (id) => {
            deleted.push(id)
          },
        },
        ...models.env,
      }),
      ports: {
        credentials: models.credentials,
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

  return { serve, signals, deleted, changed }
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

test('an agent the host does not offer cannot be set on a session, its team or its models', async () => {
  const { serve, changed } = fixture(false, ['claude-code'])

  const put = (path: string, body: JsonValue) =>
    serve(
      new Request(`http://host.test/sessions/${RUN}/${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )

  const team = {
    workers: true,
    codex: true,
    claudeCode: false,
    cursor: false,
    antigravity: false,
    preset: 'none',
  }

  expect((await put('harness', { harness: 'codex' }))?.status).toBe(400)
  expect((await put('team', { team }))?.status).toBe(400)
  expect((await put('vendor-models', { harness: 'codex', model: 'gpt-5.5' }))?.status).toBe(400)
  expect(changed).toEqual([])

  // Shuttle's own loop, and an agent the host offers, are always fine.
  expect((await put('harness', { harness: 'shuttle' }))?.status).toBe(200)
  expect((await put('harness', { harness: 'claude-code' }))?.status).toBe(200)

  expect((await put('team', { team: { ...team, codex: false, claudeCode: true } }))?.status).toBe(
    200,
  )

  expect(changed.map(([kind]) => kind)).toEqual(['harness', 'harness', 'team'])
})

test("a host that keeps the defaults as they are: a session's model is not the workspace's", async () => {
  for (const locked of [false, true]) {
    const { serve, changed } = fixture(false, undefined, locked)

    const response = await serve(
      new Request(`http://host.test/sessions/${RUN}/vendor-models`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harness: 'codex', model: 'gpt-5.5' }),
      }),
    )

    expect(response?.status).toBe(200)

    const written = changed.map(([, , runId]) => runId)

    expect(written).toEqual(locked ? [RUN] : [RUN, 'o-org1-shuttle-workspace'])
  }
})

test("a session is not switched to Shuttle's own loop while it has no model key", async () => {
  let key: string | null = null

  const { serve, changed } = fixture(false, undefined, false, {
    credentials: { ...sponsorCredentials, modelKey: async () => key },
  })

  const pick = (harness: string) =>
    serve(
      new Request(`http://host.test/sessions/${RUN}/harness`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harness }),
      }),
    )

  const unavailable = async () => {
    const response = await serve(new Request(`http://host.test/sessions/${RUN}/llm-model`))

    return z.object({ unavailable: z.string().nullable() }).parse(await response?.json())
      .unavailable
  }

  const refused = await pick('shuttle')

  expect(refused?.status).toBe(400)
  expect(await refused?.text()).toContain('This agent needs a model key')
  expect(await unavailable()).toContain('Add an OpenRouter key for your organization')

  // One that is not signed in can be picked: the message box then offers to sign in.
  expect((await pick('codex'))?.status).toBe(200)
  expect(changed).toEqual([['harness', 'codex']])

  key = 'sk-or-org'

  expect((await pick('shuttle'))?.status).toBe(200)
  expect(await unavailable()).toBeNull()
})

test('a host whose model key could not be asked for is not taken to have none', async () => {
  const { serve } = fixture(false, undefined, false, {
    credentials: {
      ...sponsorCredentials,
      modelKey: async () => {
        throw new Error('the vault is not answering')
      },
    },
  })

  const response = await serve(new Request(`http://host.test/sessions/${RUN}/llm-model`))

  expect(response?.status).toBe(200)
  expect(z.object({ unavailable: z.null() }).safeParse(await response?.json()).success).toBe(true)
})
