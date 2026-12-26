import { describe, expect, test } from 'bun:test'

import { QueryClient } from '@tanstack/react-query'

import type { ConnectionsState } from '@shuttle/api'

import { createShuttleHost, type ShuttleFetch } from '../../shuttle'
import { connectionsQuery, NO_CONNECTIONS, sessionDefaultsLocked } from './queries'

const LISTED: ConnectionsState = {
  machine: false,
  defaultHarness: 'claude-code',
  defaultTeam: NO_CONNECTIONS.defaultTeam,
  mode: 'container',
  canStore: true,
  defaultsLocked: false,
  connections: [
    {
      harness: 'claude-code',
      label: 'Claude Code',
      connected: true,
      cloud: true,
      local: null,
      updatedAt: 1,
    },
  ],
}

/** A backend that mounts `modules` and answers the connections listing with `status`. */
function backend(modules: readonly string[] | null, status = 200, unsaid = 404) {
  const asked: string[] = []

  const fetch: ShuttleFetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname

    asked.push(path)

    if (path === '/capabilities') {
      return modules === null
        ? new Response('No answer', { status: unsaid })
        : Response.json({ modules, previews: false, grants: false })
    }

    return status === 200
      ? Response.json(LISTED)
      : Response.json({ code: 'NOT_FOUND', message: 'Not found' }, { status })
  }

  return { host: createShuttleHost({ baseUrl: 'https://engine.test', fetch }), asked }
}

async function read(host: ReturnType<typeof backend>['host']) {
  return new QueryClient().query(connectionsQuery(host))
}

describe('connectionsQuery', () => {
  test('reads the listing from a backend that serves sign-in', async () => {
    const { host } = backend(['session', 'connections'])

    expect(await read(host)).toEqual(LISTED)
  })

  test('a backend that does not mount connections has none, and is not asked', async () => {
    const { host, asked } = backend(['session'])

    expect(await read(host)).toEqual(NO_CONNECTIONS)
    expect(asked).toEqual(['/capabilities'])
  })

  test('is still read when what the backend mounts could not be', async () => {
    const { host } = backend(null, 200, 502)

    expect(await read(host)).toEqual(LISTED)
  })

  test('a backend that does not say what it mounts and answers 404 has none', async () => {
    const { host } = backend(null, 404)

    expect(await read(host)).toEqual(NO_CONNECTIONS)
  })
})

describe('sessionDefaultsLocked', () => {
  test('only a listing that says so keeps the defaults from being saved', () => {
    expect(sessionDefaultsLocked({ ...LISTED, defaultsLocked: true })).toBe(true)
    expect(sessionDefaultsLocked(LISTED)).toBe(false)
    expect(sessionDefaultsLocked(NO_CONNECTIONS)).toBe(false)
    // Not known yet: a save is tried, and a refusal from such a host is not reported.
    expect(sessionDefaultsLocked(undefined)).toBe(false)
  })
})
