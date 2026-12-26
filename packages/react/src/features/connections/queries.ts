import { useQuery } from '@tanstack/react-query'

import type { ConnectionsState } from '@shuttle/api'

import { capabilitiesQuery, statusOf, useShuttleHost, type ShuttleHost } from '../../shuttle'
import { DEFAULT_TEAM } from '../sessions/team'

/**
 * What a backend that does not serve sign-in (no `connectionsApi`) is taken to say: no agent to
 * connect, and new sessions on Shuttle's own loop. Every part that shows connections then shows
 * none, and nothing waits for a sign-in.
 */
export const NO_CONNECTIONS: ConnectionsState = {
  machine: false,
  defaultHarness: 'shuttle',
  defaultTeam: DEFAULT_TEAM,
  mode: 'memory',
  canStore: false,
  defaultsLocked: false,
  connections: [],
}

/**
 * Whether the backend serves sign-in, as `GET /capabilities` says. A backend that does not say
 * is taken to serve everything, as the other parts take it. So is one that could not be asked: the
 * listing is then asked for all the same, and says for itself whether it is there.
 */
export async function servesConnections(host: ShuttleHost): Promise<boolean> {
  const capabilities = await host.capabilities().catch(() => null)

  return capabilities === null || capabilities.modules.includes('connections')
}

/** Whether the backend serves sign-in. Null until the capabilities are in. */
export function useServesConnections(): boolean | null {
  const host = useShuttleHost()
  const { data } = useQuery(capabilitiesQuery(host))

  if (data === undefined) {
    return null
  }

  return data === null || data.modules.includes('connections')
}

/**
 * Whether the host keeps the defaults for new sessions as they are, so nothing may save them.
 * Unknown until the listing is in, when a save is tried and a refusal is not reported.
 */
export function sessionDefaultsLocked(state: ConnectionsState | undefined): boolean {
  return state?.defaultsLocked === true
}

/**
 * The viewer's connections. From a host with a machine the listing covers this machine as well as
 * the cloud. Everything that shows connections reads this one query. A backend that does not serve
 * sign-in, by its capabilities or by answering 404, has none.
 */
export function connectionsQuery(host: ShuttleHost) {
  const context = host.deviceContext()

  return host.api.connections.list.queryOptions({
    context,
    queryFn: async ({ signal }) => {
      if (!(await servesConnections(host))) {
        return NO_CONNECTIONS
      }

      try {
        return await host.client.connections.list(undefined, { context, signal })
      } catch (cause) {
        if (statusOf(cause) === 404) {
          return NO_CONNECTIONS
        }

        throw cause
      }
    },
  })
}
