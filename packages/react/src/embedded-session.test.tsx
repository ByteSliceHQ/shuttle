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
  Shuttle,
  useSession,
  type ComposerMessage,
  type SessionActivity,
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

function page(
  children: ReactNode,
  host = createShuttleHost({ baseUrl: 'https://engine.example' }),
) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Shuttle.Provider host={host} router={router} identity={identity}>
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
          title={false}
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
})
