import { describe, expect, test } from 'bun:test'

import { AgentTeam, OfferedTeams } from '@shuttle/api'

import type { EngineEnv } from '../env'
import type { ShuttleHost } from '../ports/host'
import type { IdentityPort } from '../ports/identity'
import { offeredTeams, teams } from '../team/conducted'
import { describeSessionTeam, type SessionLaunch } from '../team/describe'
import type { ShuttleTeam } from '../team/team'
import { fakeEnv } from '../testing/fake-env'
import { serveShuttle, sessionApi } from './serve'

const RUN = 'o-org1-session_1'

/** Whoever the `x-test-user` header names, in org1; nobody without it. */
const byHeader: IdentityPort = {
  resolve: async (request) => {
    const userId = request.headers.get('x-test-user')

    return userId === null
      ? null
      : {
          kind: 'person',
          actor: { userId, orgId: 'org1', role: 'member', name: userId, email: '' },
        }
  },
}

interface Declared {
  readonly teams?: readonly ShuttleTeam[]
  readonly defaultTeam?: string
}

/**
 * A host with these teams, whose one run was started as `launch` says and describes its team
 * the way a session's Durable Object does.
 */
function hostWith(declared: Declared = {}, launch?: SessionLaunch): ShuttleHost {
  const stub = {
    getAccess: async () => null,
    getAgentTeam: async () =>
      describeSessionTeam(
        offeredTeams(declared.teams, declared.defaultTeam),
        launch ?? { team: null, review: false },
      ),
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, the only method these routes call on it, and the stub answers the two calls they make to a run.
  const LOOMS_RUN = { getByName: () => stub } as unknown as EngineEnv['LOOMS_RUN']

  return { ...declared, env: fakeEnv({ LOOMS_RUN }), ports: { identity: byHeader } }
}

const asAda = { headers: { 'x-test-user': 'ada' } }

async function ask(path: string, host: ShuttleHost, init: RequestInit = asAda) {
  return serveShuttle(host, { modules: [sessionApi] })(new Request(`http://host.test${path}`, init))
}

describe('GET /workspace/teams', () => {
  test('lists the conducted team alone for a host that declares none', async () => {
    const response = await ask('/workspace/teams', hostWith())

    expect(response?.status).toBe(200)

    const offered = OfferedTeams.parse(await response?.json())

    expect(offered.defaultTeam).toBe('conducted')
    expect(offered.teams.map((team) => team.name)).toEqual(['conducted'])
  })

  test("lists a host's teams and its default, without the team that reviews", async () => {
    const host = hostWith({ teams: [teams.solo(), teams.conducted()], defaultTeam: 'solo' })
    const offered = OfferedTeams.parse(await (await ask('/workspace/teams', host))?.json())

    expect(offered.defaultTeam).toBe('solo')
    expect(offered.teams.map((team) => team.name)).toEqual(['solo', 'conducted'])
    expect(offered.teams[0]).toMatchObject({ router: 'direct', aside: true })

    expect(offered.teams[0]?.agents.map((agent) => [agent.name, agent.role])).toEqual([
      ['engineer', 'lead'],
      ['aside', 'aside'],
      ['engineer-helper', 'helper'],
    ])
  })

  test('is refused to nobody the identity port knows', async () => {
    expect((await ask('/workspace/teams', hostWith(), {}))?.status).toBe(401)
  })
})

describe('GET /sessions/{id}/agents', () => {
  const declared = { teams: [teams.solo(), teams.conducted()], defaultTeam: 'solo' }

  test('carries the team the session was started on, with its router and agents', async () => {
    const response = await ask(
      `/sessions/${RUN}/agents`,
      hostWith(declared, { team: 'solo', review: false }),
    )

    expect(response?.status).toBe(200)

    const team = AgentTeam.parse(await response?.json())

    expect(team).toMatchObject({
      name: 'solo',
      label: 'One engineer',
      router: 'direct',
      aside: true,
    })

    expect(team.agents.find((agent) => agent.role === 'lead')).toEqual({
      name: 'engineer',
      label: 'Engineer',
      description: 'Does the work itself, and recruits help when the work calls for it',
      role: 'lead',
      harness: 'shuttle',
    })
  })

  test('says a session from before teams is on the conducted team', async () => {
    const response = await ask(`/sessions/${RUN}/agents`, hostWith(declared))
    const team = AgentTeam.parse(await response?.json())

    expect(team).toMatchObject({ name: 'conducted', router: 'intake', aside: true })
  })

  test("is hidden from another organization's member", async () => {
    const response = await ask('/sessions/o-org2-session_1/agents', hostWith(declared))

    expect(response?.status).toBe(404)
  })
})
