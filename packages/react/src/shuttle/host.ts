import { createORPCClient, ORPCError } from '@orpc/client'
import type { ContractRouterClient } from '@orpc/contract'
import { OpenAPILink } from '@orpc/openapi-client/fetch'
import { createTanstackQueryUtils } from '@orpc/tanstack-query'
import { z } from 'zod'

import { clientContract } from '@shuttle/api'
import type { JsonObject } from '@swirls/looms/core'
import { preloadRunStore, type RunStoreOptions } from '@swirls/looms/react'

import { eventCacheFor } from '../features/events/event-cache'
import type { AgentLooks } from '../features/sessions/agents'
import { hasText } from '../lib/text'
import type { ShuttleDevice } from './device'

/** What a single call may add to its request. */
export interface CallContext {
  /**
   * This machine's id, sent when a call is about the sandbox on this machine as well as the
   * cloud. Only a host with a device has one.
   */
  readonly deviceId?: string | null
}

/**
 * The backend's API, typed from the contract in `@shuttle/api`. Call it directly for one-off
 * requests: `await client.sessions.rename({ id, title })`.
 *
 * Everything on the contract is plain JSON (no dates, files or bigints), so what arrives is
 * exactly what the schemas say and the types need no JSON conversion applied.
 */
export type ShuttleClient = ContractRouterClient<typeof clientContract, CallContext>

function queryUtils(client: ShuttleClient) {
  return createTanstackQueryUtils(client)
}

/**
 * The same API as TanStack Query options:
 * `api.sessions.team.get.queryOptions({ input: { id } })`, `api.sessions.rename.mutationOptions()`.
 */
export type ShuttleApi = ReturnType<typeof queryUtils>

/** `fetch`, as far as Shuttle uses it. */
export type ShuttleFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface ShuttleHostOptions {
  /**
   * Where the Shuttle backend is, such as `https://build.example.com`. Left out, it is the
   * page's own origin.
   */
  readonly baseUrl?: string
  /** Makes every HTTP request, so a host can add its own credentials. Defaults to `fetch`. */
  readonly fetch?: ShuttleFetch
  /**
   * What the backend authenticates a request by, when that is not a cookie: asked before every
   * request that can carry a header (the API, signals, a run's log, an upload) and added to it.
   * An image, a download and a terminal are addresses the browser opens by itself and cannot
   * carry one; they need the backend's cookie.
   */
  readonly headers?: () => Readonly<Record<string, string>>
  /**
   * What a WebSocket the browser opens by itself (a session's terminal) tells the backend who is
   * asking, as query parameters: a browser cannot put a header on one. Asked each time a socket's
   * address is made, so a renewed credential is the one sent; an empty value is left out. An
   * address is written to logs along the way, so give only a credential that is short-lived and
   * good for nothing else. A run's live log does not use this: it has `grants`.
   */
  readonly socketParams?: () => Readonly<Record<string, string>>
  /**
   * Whether to ask the backend for read grants, which a run's live log is opened with when the
   * page cannot put a credential on its WebSocket. Left out, it is on exactly when the backend
   * is on another origin than the page. The backend gives them when it is served with a
   * `grantSecret`.
   */
  readonly grants?: boolean
  /** The machine this is running on, when it has one. */
  readonly device?: ShuttleDevice | null
  /**
   * The port sandbox previews are served on, when it is not the backend's own: a development
   * server that passes the API on to the backend does not pass on a preview's subdomain.
   */
  readonly previewPort?: string | number
  /**
   * Offers made-up workspaces in place of the real one, for looking at how the parts cope with
   * the empty, the huge and the worst case. For development.
   */
  readonly fixtures?: boolean
  /** Added to how a run's event store is opened: an observer, a different cache. */
  readonly runStore?: (userId: string) => Partial<RunStoreOptions>
  /**
   * How the host's own agents are drawn, by the name each was declared with on the backend
   * (`defineShuttleAgent`): `{ engineer: { icon: Wrench, tone: 'text-route-task' } }`. An agent
   * left out is drawn by what it is on its team.
   */
  readonly agents?: AgentLooks
}

/** What the backend serves, as `GET /capabilities` says it. */
export interface ShuttleCapabilities {
  /** The API modules the backend mounted, by name: `session`, `assets`, `terminal`, … */
  readonly modules: readonly string[]
  /** Whether sessions have previews. */
  readonly previews: boolean
  /** The engine can manage agent permissions and worktree checkpoints. */
  readonly workbench?: boolean
  /** Whether the backend gives read grants for a run's log. */
  readonly grants: boolean
}

const CapabilitiesSchema = z.object({
  modules: z.array(z.string()),
  previews: z.boolean().optional(),
  workbench: z.boolean().optional(),
  grants: z.boolean().optional(),
})

const GrantSchema = z.object({ grant: z.string().min(1), expiresAt: z.number() })

/** A grant is renewed this long before it runs out, so a reconnect never offers a dead one. */
const GRANT_RENEW_MS = 60_000

/**
 * Everything Shuttle's components need from where they are running that is not React: how to
 * reach the backend, and the machine they are on. One is made per backend, outside React, so
 * that code which runs before a page renders (a route loader) uses the same client, the same
 * query keys and the same run stores as the components that render after it.
 */
export interface ShuttleHost {
  readonly client: ShuttleClient
  readonly api: ShuttleApi
  readonly device: ShuttleDevice | null
  readonly fetch: ShuttleFetch
  /** The port sandbox previews are served on, or null when it is the backend's own. */
  readonly previewPort: string | null
  /** Whether made-up workspaces are offered in place of the real one. */
  readonly fixtures: boolean
  /** How the host draws its own agents, by name. Empty when it said nothing. */
  readonly agents: AgentLooks
  /** The backend's origin, such as `https://app.example.com`. */
  origin(): string
  /** The address of `path` (which starts with `/`) on the backend. */
  url(path: string): string
  /** The same, for a WebSocket. */
  socketUrl(path: string): string
  /** What a request that cannot go through `fetch`, such as an upload, carries: see `headers`. */
  headers(): Readonly<Record<string, string>>
  /** Whether the backend is on another origin than the page, so its cookie has to be asked for. */
  crossOrigin(): boolean
  /**
   * What the backend serves. Null when it does not say (an older backend), which the parts take
   * to mean everything. An answer is kept. A backend that could not be reached, or that failed,
   * has not answered: this rejects, and the next call asks again.
   */
  capabilities(): Promise<ShuttleCapabilities | null>
  /**
   * What a call sends so the backend answers for this machine's sandbox as well as the cloud.
   * With no device, the call is about the cloud alone.
   */
  deviceContext(): CallContext
  /**
   * Sends a named signal to a run. What the signal does is read back from the run's event
   * stream, not from the response.
   */
  signalRun(runId: string, name: string, input: JsonObject): Promise<void>
  /**
   * How a run's event store is opened for the person signed in. The provider and anything that
   * preloads are given the same object, so a store opened ahead of a page is the one it uses.
   */
  runStoreOptions(userId: string): RunStoreOptions
  /**
   * Resolves once the run's log has been read as far as it went when asked, so a page drawn
   * from it arrives whole. After a few seconds it goes ahead regardless. Never rejects.
   */
  whenRunSynced(runId: string, userId: string): Promise<void>
}

/**
 * What the backend serves, as a query: an answer is kept for as long as the page is open, and a
 * read that failed is tried again as the host's query client tries any other.
 */
export function capabilitiesQuery(host: ShuttleHost) {
  return {
    queryKey: ['shuttle', 'capabilities', host.origin()] as const,
    queryFn: () => host.capabilities(),
    staleTime: Infinity,
  }
}

/** A run refused a signal. `status` is the HTTP status it answered with. */
export class SignalError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** The HTTP status a failed call came back with, when it reached the backend at all. */
export function statusOf(cause: unknown): number | undefined {
  return cause instanceof ORPCError ? cause.status : undefined
}

export function isSignedOut(cause: unknown): boolean {
  return statusOf(cause) === 401
}

/**
 * A session stays connected for a while after it is left, so going back to it shows it at once
 * instead of downloading its log again.
 */
const SESSION_RETAIN_MS = 5 * 60_000

/** How long a page waits on a run's log before going ahead without it. */
const WAIT_MS = 4000

/** `address` with `params` added to its query, after any it already has. Empty values are left out. */
function withSocketParams(address: string, params: Readonly<Record<string, string>>): string {
  const added = Object.entries(params)
    .filter(([, value]) => value !== '')
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)

  if (added.length === 0) {
    return address
  }

  return `${address}${address.includes('?') ? '&' : '?'}${added.join('&')}`
}

/**
 * What the backend said it serves. Null when it said something else, such as the page a server
 * gives for any address it does not know.
 */
function capabilitiesIn(text: string): ShuttleCapabilities | null {
  try {
    const said = CapabilitiesSchema.parse(JSON.parse(text))

    return {
      modules: said.modules,
      workbench: said.workbench ?? false,
      previews: said.previews ?? true,
      grants: said.grants ?? false,
    }
  } catch {
    return null
  }
}

export function createShuttleHost(options: ShuttleHostOptions = {}): ShuttleHost {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '')
  const device = options.device ?? null
  const send: ShuttleFetch = options.fetch ?? ((input, init) => fetch(input, init))
  const extraHeaders = () => options.headers?.() ?? {}

  /** The backend's origin: the one it was given, or the page's own. */
  const origin = () => (baseUrl !== '' ? baseUrl : window.location.origin)

  const crossOrigin = () =>
    baseUrl !== '' &&
    typeof window !== 'undefined' &&
    new URL(baseUrl, window.location.href).origin !== window.location.origin

  /** Every request the parts send through `fetch`: with the host's headers, and its cookie. */
  const request: ShuttleFetch = (input, init) => {
    const headers = new Headers(init?.headers)

    for (const [name, value] of Object.entries(extraHeaders())) {
      headers.set(name, value)
    }

    // A browser leaves the cookie off a request to another origin unless it is asked for.
    return send(input, {
      ...init,
      headers,
      credentials: init?.credentials ?? (crossOrigin() ? 'include' : undefined),
    })
  }

  const grantsWanted = () => options.grants ?? crossOrigin()
  const grants = new Map<string, z.infer<typeof GrantSchema>>()
  const asking = new Map<string, Promise<void>>()

  /** Asks the backend for a run's read grant, once at a time. A refusal leaves the run without. */
  const renewGrant = (runId: string): Promise<void> => {
    const pending = asking.get(runId)

    if (pending) {
      return pending
    }

    const asked = request(`${baseUrl}/runs/${encodeURIComponent(runId)}/grant`, { method: 'POST' })
      .then(async (response) => {
        const given = response.ok ? GrantSchema.safeParse(await response.json()) : null

        if (given?.success === true) {
          grants.set(runId, given.data)
        }
      })
      .catch(() => {})
      .finally(() => {
        asking.delete(runId)
      })

    asking.set(runId, asked)

    return asked
  }

  /**
   * The run's read grant, for its store's next connection. One that is missing or about to run
   * out is asked for now, and is there by the time the store connects again.
   */
  const grantFor = (runId: string): string | undefined => {
    if (runId === '' || !grantsWanted()) {
      return undefined
    }

    const held = grants.get(runId)

    if (held === undefined || held.expiresAt - Date.now() < GRANT_RENEW_MS) {
      void renewGrant(runId)
    }

    return held !== undefined && held.expiresAt > Date.now() ? held.grant : undefined
  }

  // Where the types are Bun's, `fetch` also has a `preconnect`, which a run store never calls.
  const storeFetch: typeof fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => request(input, init),
    { preconnect: () => {} },
  )

  let capabilities: Promise<ShuttleCapabilities | null> | undefined

  const readCapabilities = async (): Promise<ShuttleCapabilities | null> => {
    const response = await request(`${baseUrl}/capabilities`)

    // An older backend has no such route.
    if (response.status === 404) {
      return null
    }

    if (!response.ok) {
      throw new ORPCError('CAPABILITIES_UNREAD', {
        status: response.status,
        message: `The backend did not say what it serves (${response.status}).`,
      })
    }

    return capabilitiesIn(await response.text())
  }

  const client: ShuttleClient = createORPCClient(
    new OpenAPILink<CallContext>(clientContract, {
      url: origin,
      fetch: (input, init) => request(input, init),
      headers: ({ context }) =>
        hasText(context.deviceId) ? { 'x-shuttle-device': context.deviceId } : {},
    }),
  )

  const runStores = new Map<string, RunStoreOptions>()

  function runStoreOptions(userId: string): RunStoreOptions {
    const existing = runStores.get(userId)

    if (existing) {
      return existing
    }

    const created: RunStoreOptions = {
      endpoint: baseUrl,
      // SSE holds one of the browser's six HTTP/1.1 connections per origin for each run store;
      // across a few tabs that starves route chunks and API calls. WebSockets have their own pool.
      transport: 'websocket',
      retainMs: SESSION_RETAIN_MS,
      cache: eventCacheFor(userId),
      // The run's log is read with the same credentials as every other call, and its live
      // socket, which can carry none, with a grant.
      fetch: storeFetch,
      grant: grantFor,
      ...options.runStore?.(userId),
    }

    runStores.set(userId, created)

    return created
  }

  return {
    client,
    api: queryUtils(client),
    device,
    fetch: request,
    previewPort: options.previewPort === undefined ? null : String(options.previewPort),
    fixtures: options.fixtures ?? false,
    agents: options.agents ?? {},
    origin,
    url: (path) => `${baseUrl}${path}`,
    socketUrl: (path) =>
      withSocketParams(`${origin().replace(/^http/, 'ws')}${path}`, options.socketParams?.() ?? {}),
    headers: extraHeaders,
    crossOrigin,

    capabilities() {
      capabilities ??= readCapabilities().catch((cause: unknown) => {
        capabilities = undefined

        throw cause
      })

      return capabilities
    },
    deviceContext: () => ({ deviceId: device?.deviceId ?? null }),
    runStoreOptions,

    async signalRun(runId, name, input) {
      // Looms takes a signal's input wrapped as `{ input }`. `respond=async` has the run answer
      // once the signal is on its log, since the page follows what happens next on the stream.
      const response = await request(
        `${baseUrl}/runs/${encodeURIComponent(runId)}/signals/${name}?respond=async`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ input }),
        },
      )

      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).trim().slice(0, 300)

        throw new SignalError(
          detail !== '' ? detail : `The session refused the request (${response.status}).`,
          response.status,
        )
      }
    },

    async whenRunSynced(runId, userId) {
      // With a grant in hand the store's first connection is live, with no refusal to recover from.
      if (grantsWanted()) {
        await renewGrant(runId)
      }

      await preloadRunStore(runId, {
        ...runStoreOptions(userId),
        signal: AbortSignal.timeout(WAIT_MS),
      }).catch(() => {})
    },
  }
}
