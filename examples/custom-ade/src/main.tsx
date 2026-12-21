import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { Map as MapIcon } from 'lucide-react'
import {
  Profiler,
  StrictMode,
  Suspense,
  useMemo,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'

import {
  createSessionReplay,
  createShuttleHost,
  defaultArtifactTypes,
  readReplay,
  sessionReplayAnswers,
  Shuttle,
  useRunProgress,
  useRunSteps,
  useSession,
  type ArtifactType,
  type ReplayEvent,
  type ReplayMessage,
  type ShuttleDestination,
  type ShuttleIdentity,
  type ShuttleRouter,
} from '@shuttle/react'
import { TooltipProvider } from '@shuttle/react/ui'

import recorded from './recording.json?raw'

import './styles.css'

const params = new URLSearchParams(location.search)

/**
 * `?replay` plays a recorded session with no backend: `?replay=start` from its beginning,
 * `?replay=4000` from four seconds in, `?replay` from its end. `&speed=2` plays it faster and
 * `&layout=shuttle` shows it in Shuttle's own arrangement.
 */
const replaying = params.has('replay')
const REPLAY_RUN = 'o-acme-replay'
const replayFrom = params.get('replay') ?? ''
const recording = readReplay(recorded)

/**
 * What the session records after a message sent while a recording plays: that it was taken as
 * a question, then a turn in which the agent says back what it was sent.
 */
function echo(message: ReplayMessage): ReplayEvent[] {
  const session = recording.find((event) => event.type === 'shuttle.user.said')?.threadId
  const agent = recording.find((event) => event.type === 'agent.message')?.threadId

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
      events: recording,
      from: replayFrom === '' ? 'end' : replayFrom === 'start' ? 'start' : Number(replayFrom),
      speed: Number(params.get('speed') ?? '1'),
      answer: (request) => {
        const answer = sessionReplayAnswers(request)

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

/**
 * `&profile` counts what React renders, for comparing a change: read `__shuttleProfile` once
 * `__shuttleReplay.position()` has passed its `duration`.
 */
const profile: Record<string, { commits: number; renderMs: number }> = {}

Object.assign(window, { __shuttleProfile: profile, __shuttleReplay: replay })

function onRender(id: string, _phase: string, actualDuration: number) {
  const entry = (profile[id] ??= { commits: 0, renderMs: 0 })

  entry.commits += 1
  entry.renderMs += actualDuration
}

/** Counts what one part renders, when the page is asked to. */
function Measured({ id, children }: { id: string; children: ReactNode }) {
  return params.has('profile') ? (
    <Profiler id={id} onRender={onRender}>
      {children}
    </Profiler>
  ) : (
    children
  )
}

const sessionId = replay ? REPLAY_RUN : (params.get('session') ?? '')

const replayIdentity: ShuttleIdentity = {
  tenant: {
    user: { id: 'user_replay', name: 'You', email: '' },
    org: { id: 'acme', role: 'member' },
    runs: {
      workspace: 'o-acme-shuttle-workspace',
      personal: 'o-acme-member-user_replay-shuttle-workspace',
      pulls: null,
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

/** A part of this host's own, reading the same session the stock parts do. */
function StatusStrip() {
  const { status, identities, events, team } = useSession()

  return (
    <div data-status-strip className="text-muted-foreground border-b px-3 py-1 text-[11px]">
      custom strip · {status} · {team?.label ?? 'team not read yet'} · {identities.size} agents ·{' '}
      {events.length} events
    </div>
  )
}

/**
 * `&view=preview` is a page that is not a session view: the session's plan and latest steps beside
 * its browser artifact, whose marks this page takes itself, with `Shuttle.Provider` above them and
 * no `Shuttle.Session`.
 */
function PreviewPage({ id }: { id: string }) {
  const { activity, plan } = useRunProgress(id)
  const steps = useRunSteps(id)
  const [note, setNote] = useState('')

  return (
    <div data-preview-page className="grid h-dvh grid-cols-[260px_minmax(0,1fr)]">
      <aside className="overflow-auto border-r p-3 text-[13px]">
        <p className="text-muted-foreground mb-2 text-[11px]">
          {activity} · plan revision {plan.revision}
        </p>
        <ol className="space-y-1">
          {plan.items.map((item) => (
            <li key={item.id} data-plan-item={item.status}>
              {item.title} <span className="text-muted-foreground">{item.status}</span>
            </li>
          ))}
        </ol>
        {plan.items.length === 0 ? <p className="text-muted-foreground">No plan yet.</p> : null}
        <ul className="text-muted-foreground mt-3 space-y-1">
          {steps.map((step) => (
            <li key={step.id}>{step.label}</li>
          ))}
        </ul>
      </aside>
      <div className="flex min-h-0 flex-col">
        <Shuttle.Artifact
          id={id}
          kind="browser"
          className="min-h-0 flex-1"
          onSend={(text) => {
            setNote(text)

            return true
          }}
        />
        {note === '' ? null : (
          <pre data-preview-note className="max-h-40 overflow-auto border-t p-3 text-[11px]">
            {note}
          </pre>
        )}
      </div>
    </div>
  )
}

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
        {params.get('view') === 'preview' ? (
          <PreviewPage id={sessionId} />
        ) : (
          <Shuttle.Session id={sessionId} artifactTypes={[...defaultArtifactTypes, notes]}>
            {params.get('layout') === 'shuttle' ? (
              <div className="flex h-dvh flex-col">
                <Shuttle.SessionLayout />
              </div>
            ) : (
              <>
                <div className="grid h-dvh grid-cols-[minmax(0,1fr)_420px] grid-rows-[auto_auto_minmax(0,1fr)]">
                  <div className="col-span-2">
                    <Measured id="header">
                      <Shuttle.SessionHeader />
                    </Measured>
                  </div>
                  <div className="col-span-2">
                    <Measured id="strip">
                      <StatusStrip />
                    </Measured>
                  </div>
                  <main className="flex min-h-0 flex-col">
                    <Measured id="conversation">
                      <Shuttle.Conversation />
                    </Measured>
                    <Measured id="composer">
                      <Shuttle.Composer />
                    </Measured>
                  </main>
                  <aside className="min-h-0 border-l">
                    <Measured id="artifacts">
                      <Shuttle.Artifacts />
                    </Measured>
                  </aside>
                </div>
                <Shuttle.Palette />
              </>
            )}
          </Shuttle.Session>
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
  params.has('profile') ? (
    <Profiler id="session" onRender={onRender}>
      {page}
    </Profiler>
  ) : (
    <StrictMode>{page}</StrictMode>
  ),
)
