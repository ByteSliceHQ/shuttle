import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { Map as MapIcon } from 'lucide-react'
import { StrictMode, Suspense, useMemo, type AnchorHTMLAttributes } from 'react'
import { createRoot } from 'react-dom/client'

import {
  createSessionReplay,
  createShuttleHost,
  defaultArtifactTypes,
  readReplay,
  sessionReplayAnswers,
  Shuttle,
  type ArtifactType,
  type ReplayEvent,
  type ReplayMessage,
  type ShuttleDestination,
  type ShuttleIdentity,
  type ShuttleRouter,
} from '@shuttle/react'
import { TooltipProvider } from '@shuttle/react/ui'

import { Measured, profiling } from './measured'
import { Notebook } from './notebook/notebook'
import { PreviewPage } from './preview-page'
import { recordedAsks } from './recorded-asks'
import { recordedFiles, recordedPull } from './recorded-files'
import recorded from './recording.json?raw'

import './styles.css'

const params = new URLSearchParams(location.search)

/** Which page this is: the notebook, Shuttle's own look, or a page that is not a session view. */
const showsShuttle = params.get('layout') === 'shuttle'
const showsPreview = params.get('view') === 'preview'

// The notebook is on paper. The other two are Shuttle's, which are dark.
document.documentElement.classList.toggle('dark', showsShuttle || showsPreview)

/**
 * `?replay` plays a recorded session with no backend: `?replay=start` from its beginning,
 * `?replay=4000` from four seconds in, `?replay` from its end. `&speed=2` plays it faster and
 * `&layout=shuttle` shows it in Shuttle's own arrangement. `&asks` ends it with things to answer.
 */
const replaying = params.has('replay')
const REPLAY_RUN = 'o-acme-replay'
const replayFrom = params.get('replay') ?? ''
const recording = readReplay(recorded)
const recordedAgent = recording.find((event) => event.type === 'agent.message')?.threadId

const asks =
  params.has('asks') && recordedAgent !== undefined
    ? recordedAsks((recording.at(-1)?.at ?? 0) + 1, recordedAgent)
    : []

/**
 * What the session records after a message sent while a recording plays: that it was taken as
 * a question, then a turn in which the agent says back what it was sent.
 */
function echo(message: ReplayMessage): ReplayEvent[] {
  const session = recording.find((event) => event.type === 'shuttle.user.said')?.threadId
  const agent = recordedAgent

  if (session === undefined || agent === undefined) {
    return []
  }

  const reply = `This is a recording, so nothing ran. You said: "${message.text}"`
  const words = reply.split(/(?<=\s)/)
  const said = 900 + words.length * 45
  const turn = 99

  return [
    {
      at: 300,
      type: 'shuttle.routed',
      threadId: session,
      payload: {
        messageId: message.messageId,
        kind: 'question',
        targetThreadId: null,
        summary: 'answered from the recording',
        queued: false,
      },
    },
    { at: 600, type: 'agent.turn.started', threadId: agent, payload: { turn } },
    ...words.map((delta, index) => ({
      at: 900 + index * 45,
      type: 'agent.turn.text_delta',
      payload: { delta, turn },
      threadId: agent,
      ephemeral: true,
    })),
    {
      at: said,
      type: 'agent.message',
      payload: { message: { role: 'assistant', content: reply }, turn },
      threadId: agent,
    },
    { at: said + 10, type: 'agent.turn.settled', threadId: agent, payload: { turn } },
  ]
}

const replay = replaying
  ? createSessionReplay({
      runId: REPLAY_RUN,
      events: [
        ...recording.slice(0, 1),
        ...recordedPull(REPLAY_RUN),
        ...recording.slice(1),
        ...asks,
      ],
      from: replayFrom === '' ? 'end' : replayFrom === 'start' ? 'start' : Number(replayFrom),
      speed: Number(params.get('speed') ?? '1'),
      answer: (request) => {
        const answer = sessionReplayAnswers(request) ?? recordedFiles(request)

        if (answer === undefined) {
          console.info(`[replay] nothing answers ${request.method} ${request.path}`)
        }

        return answer
      },
      onSay: echo,
    })
  : null

/**
 * How this host draws its own agent. The cartographer is declared on the backend, in
 * `worker/team.ts`, with its label and description; the page adds what a backend cannot hold,
 * an icon, under the name the agent was declared with.
 */
const agents = { cartographer: { icon: MapIcon, tone: 'text-route-idea' } }

const host = replay
  ? createShuttleHost({ fetch: replay.fetch, runStore: replay.runStore, agents })
  : createShuttleHost({
      agents,
      // Vite serves this page and passes the API on to the Worker, but a preview of a sandbox
      // port is a subdomain of the Worker itself.
      previewPort: import.meta.env.VITE_SHUTTLE_WORKER_PORT,
    })

const queryClient = new QueryClient()

Object.assign(window, { __shuttleReplay: replay })

const sessionId = replay ? REPLAY_RUN : (params.get('session') ?? '')

const replayIdentity: ShuttleIdentity = {
  tenant: {
    user: { id: 'user_replay', name: 'You', email: '' },
    org: { id: 'acme', role: 'member' },
    runs: {
      workspace: 'o-acme-shuttle-workspace',
      personal: 'o-acme-member-user_replay-shuttle-workspace',
      // The recording has its pull request in it, so it is the inbox too.
      pulls: REPLAY_RUN,
      playbook: 'o-acme-shuttle-playbook',
    },
  },
  listPeople: async () => [],
}

// This host has one page, so every destination is that page.
const router: ShuttleRouter = {
  Link: ({ to, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: ShuttleDestination }) => (
    <a {...rest} href={to.page === 'session' ? `?session=${to.sessionId}` : '#'} />
  ),
  navigate: () => {},
  location: { page: 'session', sessionId },
}

const notes: ArtifactType = {
  kind: 'acme:notes',
  label: 'Notes',
  icon: null,
  single: true,
  launcher: {},
  render: ({ runId }) => (
    <p data-notes className="p-4 text-[13px]">
      Notes for {runId.slice(-6)}
    </p>
  ),
}

const artifactTypes = [...defaultArtifactTypes, notes]

function MyCustomADE() {
  const tenant = useQuery({
    queryKey: ['me'],
    queryFn: () => host.client.tenant.me(),
    enabled: !replaying,
  }).data

  const identity = useMemo<ShuttleIdentity | null>(
    () => (replaying ? replayIdentity : tenant ? { tenant, listPeople: async () => [] } : null),
    [tenant],
  )

  if (!identity) {
    return <p className="p-4">Signing in…</p>
  }

  return (
    <Shuttle.Provider host={host} router={router} identity={identity}>
      <Suspense fallback={<p className="p-4">Opening…</p>}>
        {showsPreview ? (
          <PreviewPage id={sessionId} />
        ) : showsShuttle ? (
          <Shuttle.Session id={sessionId} artifactTypes={artifactTypes}>
            <div className="flex h-dvh flex-col">
              <Shuttle.SessionLayout />
            </div>
          </Shuttle.Session>
        ) : (
          <Notebook id={sessionId} artifactTypes={artifactTypes} />
        )}
      </Suspense>
    </Shuttle.Provider>
  )
}

const page = (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <MyCustomADE />
    </TooltipProvider>
  </QueryClientProvider>
)

createRoot(document.getElementById('root')!).render(
  // Strict mode renders everything twice, which a count of renders should not include.
  profiling ? <Measured id="session">{page}</Measured> : <StrictMode>{page}</StrictMode>,
)
