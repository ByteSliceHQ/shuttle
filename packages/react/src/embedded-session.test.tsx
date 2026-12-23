/**
 * A host that shows a session inside a page of its own, written as such hosts are today: the
 * parts put together by hand, a ticket for a credential, and the session only watched or driven.
 * It is checked for types with the rest of the package, so a change that would break such a host
 * fails here first; the new ways of doing the same are below it, beside the old.
 */
import { describe, expect, test } from 'bun:test'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Suspense, type AnchorHTMLAttributes, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  createShuttleHost,
  previewAddress,
  previewUrl,
  Shuttle,
  useRunProgress,
  useSession,
  useSessionProgress,
  type ComposerMessage,
  type SessionActivity,
  type SessionProgress,
  type ShuttleDestination,
  type ShuttleIdentity,
  type ShuttleRouter,
} from './index'
import { TooltipProvider } from './ui'

const RUN_ID = 'o-org1-session_1'

// The session is shown inside the host's own page, so none of Shuttle's places has one there.
const router: ShuttleRouter = {
  Link: ({
    to: _to,
    children,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: ShuttleDestination }) => (
    <a {...rest}>{children}</a>
  ),
  navigate: () => {},
  location: null,
}

const identity: ShuttleIdentity = {
  tenant: {
    user: { id: 'user_1', name: 'You', email: '' },
    org: { id: 'org1', role: 'member' },
    runs: {
      workspace: 'o-org1-shuttle-workspace',
      personal: 'o-org1-member-user_1-shuttle-workspace',
      pulls: null,
      playbook: 'o-org1-shuttle-playbook',
    },
  },
  listPeople: () => Promise.resolve([]),
}

/** Reads the session as a part of the host's own does. */
function ActivityReport({ onActivity }: { onActivity: (activity: SessionActivity) => void }) {
  onActivity(useSession().activity.activity)

  return null
}

const engineHost = () => createShuttleHost({ baseUrl: 'https://engine.example' })

function page(children: ReactNode, shown = engineHost()) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Shuttle.Provider host={shown} router={router} identity={identity}>
        <TooltipProvider>{children}</TooltipProvider>
      </Shuttle.Provider>
    </QueryClientProvider>,
  )
}

describe('a host that shows a session inside its own page', () => {
  test('makes a host that sends a ticket, and a socket address of its own', () => {
    let ticket = 'first'

    const base = createShuttleHost({
      baseUrl: 'https://engine.example/shuttle',
      headers: () => ({ authorization: `Bearer ${ticket}` }),
      grants: true,
    })

    // The host as such a page has made it until now: the socket's address written by hand.
    const host = {
      ...base,
      socketUrl: (path: string) => {
        const url = new URL(base.url(path).replace(/^http/, 'ws'))

        url.searchParams.set('ticket', ticket)

        return url.toString()
      },
    }

    ticket = 'second'

    expect(host.headers()).toEqual({ authorization: 'Bearer second' })

    expect(host.socketUrl('/sessions/s1/sandbox/terminal')).toBe(
      'wss://engine.example/shuttle/sessions/s1/sandbox/terminal?ticket=second',
    )

    // And as `socketParams` makes it, which says the same.
    const plain = createShuttleHost({
      baseUrl: 'https://engine.example/shuttle',
      socketParams: () => ({ ticket }),
    })

    expect(plain.socketUrl('/sessions/s1/sandbox/terminal')).toBe(
      host.socketUrl('/sessions/s1/sandbox/terminal'),
    )

    expect(page(<p>inside</p>, host)).toBe('<p>inside</p>')
  })

  test('puts the parts together by hand, as before', () => {
    const composer: ReactNode = <p>Continue through the thread</p>

    // Built, not drawn: a session follows a live run, which a test has none of. That it is
    // built at all is the check, since the package's types are checked over this file.
    const byHand = (
      <Suspense fallback={<p>Opening the session…</p>}>
        <Shuttle.Session id={RUN_ID} readOnly={false}>
          <ActivityReport onActivity={() => {}} />
          <Shuttle.SessionHeader />
          <Shuttle.Conversation />
          {composer ?? <Shuttle.Composer />}
          <Shuttle.Artifacts />
        </Shuttle.Session>
      </Suspense>
    )

    expect(byHand.props).toBeDefined()
  })

  test("uses Shuttle's own arrangement, with its own message path and header", () => {
    const sent: ComposerMessage[] = []

    const arranged = (
      <Shuttle.Session id={RUN_ID} onActivity={(_activity: SessionActivity) => {}}>
        <Shuttle.SessionLayout
          agents={false}
          events={false}
          header={null}
          shortcuts={false}
          composer={
            <Shuttle.Composer
              disabled={false}
              send={async (message) => {
                sent.push(message)
              }}
            />
          }
        />
      </Shuttle.Session>
    )

    // Left as it is, the arrangement is Shuttle's whole one.
    const whole = (
      <Shuttle.Session id={RUN_ID}>
        <Shuttle.SessionLayout />
      </Shuttle.Session>
    )

    expect(arranged.props).toBeDefined()
    expect(whole.props).toBeDefined()
    expect(sent).toEqual([])
  })

  test("shows one of a session's artifacts and reads its progress on a page that is not a session view", () => {
    const sent: string[] = []

    // Built, not drawn, as above: both follow a live run. Neither is inside a `Shuttle.Session`.
    const bare = (
      <>
        <Shuttle.Artifact id={RUN_ID} kind="browser" />
        <Shuttle.Artifact id={RUN_ID} kind="files" readOnly />
        <Shuttle.Artifact
          id={RUN_ID}
          kind="browser"
          target={previewAddress({ file: 'shop/mock.html' })}
          toolbar={<Shuttle.PageBar name={null} />}
          onSend={(text) => {
            sent.push(text)

            return true
          }}
          onMarks={(marks) => {
            if (marks !== null) {
              sent.push(`${marks.count}: ${marks.text}`)
              marks.clear()
            }
          }}
          empty={<p>No page yet</p>}
          className="h-96"
        />
        <PlanReport id={RUN_ID} />
      </>
    )

    const inside = (
      <Shuttle.Session id={RUN_ID}>
        <OwnPlan />
      </Shuttle.Session>
    )

    expect(bare.props).toBeDefined()
    expect(inside.props).toBeDefined()
    expect(sent).toEqual([])

    // A port's address is the one the Browser tab opens, for a host that frames it itself.
    expect(previewUrl(5173, 'ab12', 'previews.example', engineHost())).toBe(
      'https://p5173-ab12.previews.example',
    )
  })
})

/** A page of the host's own that shows a session's plan from outside any session view. */
function PlanReport({ id }: { id: string }) {
  const progress: SessionProgress = useRunProgress(id)

  return <p>{progress.plan.items.map((item) => `${item.title}: ${item.status}`).join(', ')}</p>
}

/** A part of the host's own inside a session view. */
function OwnPlan() {
  const { plan, previews, activity } = useSessionProgress()

  return (
    <p>
      {activity} · {plan.items.length} steps · {previews.length} pages
    </p>
  )
}
