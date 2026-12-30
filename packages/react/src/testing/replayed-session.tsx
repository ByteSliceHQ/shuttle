import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { SandboxWorkspace } from '@shuttle/api'
import type { JsonObject } from '@swirls/looms/core'

import {
  createSessionReplay,
  createShuttleHost,
  Shuttle,
  sessionQueries,
  sessionReplayAnswers,
  type ReplayEvent,
  type SessionProps,
  type ShuttleDestination,
  type ShuttleHost,
  type ShuttleIdentity,
  type ShuttleRouter,
} from '../index'
import { TooltipProvider } from '../ui'

export const ROOT = 'thr_root'
export const ENGINEER = 'thr_engineer'

/** Links that go nowhere, with the page they name as their address. */
export const router: ShuttleRouter = {
  Link: ({
    to,
    children,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: ShuttleDestination }) => (
    <a href={`/${to.page}`} {...rest}>
      {children}
    </a>
  ),
  navigate: () => {},
  location: null,
}

export const identity: ShuttleIdentity = {
  tenant: {
    user: { id: 'user_1', name: 'You', email: '' },
    org: { id: 'org1', role: 'member' },
    runs: { workspace: 'workspace', personal: 'personal', pulls: null, playbook: 'playbook' },
  },
  listPeople: () => Promise.resolve([]),
}

export interface ReplaySignal {
  readonly name: string
  readonly input: JsonObject
}

/** A session with a goal and one agent at work, and whatever a test adds. */
export function sessionEvents(...more: ReplayEvent[]): ReplayEvent[] {
  return [
    {
      at: 0,
      type: 'runtime.run.started',
      payload: {
        rootThreadId: ROOT,
        kind: 'shuttle-session',
        definitionName: 'coding',
        definitionVersion: 'v1',
        input: { goal: 'Ship the form', playbookVersion: 0, lessons: [] },
        requestedThreadId: null,
      },
    },
    {
      at: 0,
      type: 'runtime.thread.started',
      payload: {
        threadId: ROOT,
        kind: 'shuttle-session',
        definitionName: 'coding',
        definitionVersion: 'v1',
        input: { goal: 'Ship the form', playbookVersion: 0, lessons: [] },
        parentThreadId: null,
      },
      threadId: ROOT,
    },
    {
      at: 1,
      type: 'shuttle.agent.spawned',
      payload: {
        childThreadId: ENGINEER,
        agent: 'engineer',
        role: 'lead',
        generation: 0,
        reason: 'initial',
      },
      threadId: ROOT,
    },
    {
      at: 2,
      type: 'runtime.thread.started',
      payload: {
        threadId: ENGINEER,
        kind: 'agent',
        definitionName: 'engineer',
        definitionVersion: 'v1',
        input: { text: 'Ship the form' },
        parentThreadId: ROOT,
      },
      threadId: ENGINEER,
      parentThreadId: ROOT,
    },
    ...more,
  ]
}

/**
 * A recorded session, read to its end, and a way to draw things in it as they first appear. Each
 * needs a run id of its own, since what a run recorded is kept by it for as long as the page is.
 * Nothing after the first drawing happens: there is no document, so no effect runs.
 */
export async function replayedSession(
  id: string,
  events: readonly ReplayEvent[],
  /** What the session's sandbox has said of its files. Left out, they are still being read. */
  workspace?: SandboxWorkspace,
) {
  const replay = createSessionReplay({
    runId: id,
    events: [...events],
    answer: sessionReplayAnswers,
  })

  /** What the parts told the run, in order. */
  const signals: ReplaySignal[] = []

  const host: ShuttleHost = {
    ...createShuttleHost({
      baseUrl: 'https://engine.example',
      fetch: replay.fetch,
      runStore: replay.runStore,
    }),
    signalRun: async (_runId, name, input) => {
      signals.push({ name, input })
    },
  }

  await host.whenRunSynced(id, 'user_1')

  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })

  // What the header, the conversation and the message box wait for before they draw.
  const queries = sessionQueries(host, id)

  await Promise.all([
    client.query(queries.harness),
    client.query(queries.team),
    client.query(queries.llmModel),
    client.query(queries.vendorModels),
  ])

  if (workspace !== undefined) {
    client.setQueryData(host.api.sandbox.workspace.queryKey({ input: { id } }), workspace)
  }

  /** Draws on a page with the provider alone, given the session's id. */
  const page = (draw: (id: string) => ReactNode) =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Shuttle.Provider host={host} router={router} identity={identity}>
          <TooltipProvider>{draw(id)}</TooltipProvider>
        </Shuttle.Provider>
      </QueryClientProvider>,
    )

  return {
    page,
    host,
    client,
    signals,
    /** Draws inside the session. */
    session: (children: ReactNode, props: Omit<SessionProps, 'id' | 'children'> = {}) =>
      page(() => (
        <Shuttle.Session id={id} {...props}>
          {children}
        </Shuttle.Session>
      )),
  }
}

/** Storage that lasts as long as the test, for what the parts keep in the browser. */
export function memoryStorage() {
  const kept = new Map<string, string>()

  return {
    keys: () => [...kept.keys()],
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  }
}
