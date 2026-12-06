import { describe, expect, test } from 'bun:test'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'

import type { PullRequestOpeners } from '@shuttle/api'

import { createShuttleHost, ShuttleProvider, type ShuttleIdentity } from '../../shuttle'
import type { ShuttleRouter } from '../../shuttle/router'
import { PullPublishCard } from './pull-publish-card'
import type { FeedItem } from './session-feed'

const RUN_ID = 'session_1'

const host = createShuttleHost({ baseUrl: 'https://shuttle.example' })

const router: ShuttleRouter = {
  Link: ({ to, ...rest }) => <a {...rest} data-page={to.page} />,
  navigate: () => {},
  location: { page: 'session', sessionId: RUN_ID },
}

const identity: ShuttleIdentity = {
  tenant: {
    user: { id: 'user_1', name: 'Ada', email: 'ada@example.com' },
    org: { id: 'org_1', role: 'owner' },
    runs: { workspace: 'w', personal: 'm', pulls: 'p', playbook: 'b' },
  },
  listPeople: async () => [],
}

type Question = Extract<FeedItem, { kind: 'question' }>

function card(overrides: Partial<Question> = {}): Question {
  return {
    kind: 'question',
    id: 'q1',
    seq: 1,
    ts: 0,
    threadId: 'thr_1',
    approvalId: 'pr_publish_1',
    title: 'Publish pull requests?',
    defaults: { title: 'feat: a change', body: '' },
    ...overrides,
  }
}

/** The card as it first draws, knowing `openers` (or not yet, when undefined). */
function draw(item: Question, openers: PullRequestOpeners | undefined, readOnly = false): string {
  const queryClient = new QueryClient()

  if (openers !== undefined) {
    queryClient.setQueryData(
      host.api.sessions.pullRequestOpener.queryOptions({ input: { id: RUN_ID } }).queryKey,
      openers,
    )
  }

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <ShuttleProvider host={host} router={router} identity={identity}>
        <PullPublishCard
          item={item}
          context={{ runId: RUN_ID, readOnly, identities: new Map(), onInspect: () => {} }}
        />
      </ShuttleProvider>
    </QueryClientProvider>,
  )
}

/** The label of the option that is checked in the "Open as" choice, if it is drawn. */
function checked(html: string): string | null {
  return /role="radio" aria-checked="true"[^>]*>([^<]*)</.exec(html)?.[1] ?? null
}

const linked = { you: { login: 'octocat' }, connectable: true }

describe('the publish card’s "Open as" choice', () => {
  test('starts on the person approving it, named by their GitHub login', () => {
    const html = draw(card(), linked)

    expect(html).toContain('Open as')
    expect(checked(html)).toBe('@octocat')
    expect(html).toContain('>Shuttle</button>')
    expect(html).toContain('You open the pull request; Shuttle authors the commits.')
  })

  test('is not offered to someone with no GitHub account connected, who is told why', () => {
    const html = draw(card(), { you: null, connectable: true })

    expect(html).not.toContain('role="radio"')
    expect(html).toContain('Shuttle will open this pull request')
    // A link to where the host has GitHub settings, named and never addressed.
    expect(html).toMatch(/<a[^>]*data-page="github"[^>]*>Connect GitHub<\/a>/)
  })

  test('says nothing where the host cannot act as its people at all', () => {
    const html = draw(card(), { you: null, connectable: false })

    expect(html).not.toContain('role="radio"')
    expect(html).not.toContain('Connect GitHub')
  })

  test('is not drawn before who they are on GitHub is known', () => {
    expect(draw(card(), undefined)).not.toContain('Open as')
  })

  test('is not offered for a pull request that already exists: it keeps who opened it', () => {
    const html = draw(
      card({ defaults: { title: 't', body: '', existingPullLabel: 'acme/shop#7' } }),
      linked,
    )

    expect(html).toContain('Push update')
    expect(html).not.toContain('Open as')
  })

  test('is not offered for a publish that opens no pull request', () => {
    const html = draw(card({ defaults: { title: 't', body: '', branchOnly: true } }), linked)

    expect(html).not.toContain('Open as')
  })

  test('is gone once the card is decided', () => {
    const html = draw(card({ decision: { answer: 'publish', ts: 0 } }), linked)

    expect(html).not.toContain('Open as')
  })
})

describe('the publish card once pull requests are opened', () => {
  const pull = {
    fullName: 'acme/shop',
    number: 7,
    url: 'https://github.com/acme/shop/pull/7',
    draft: true,
    outcome: 'opened',
  } as const

  function published(openedBy: string | undefined): string {
    return draw(
      card({
        decision: { answer: 'publish', ts: 0 },
        publish: { status: 'published', pulls: [{ ...pull, openedBy }] },
      }),
      linked,
    )
  }

  test('says the agent proposed it and the person opened it', () => {
    const html = published('octocat')

    expect(html).toContain('Proposed by')
    expect(html).toContain('Opened as @octocat.')
    expect(html).not.toContain('Opened by')
  })

  test('names the App as Shuttle', () => {
    expect(published('shuttle-codes[bot]')).toContain('Opened as Shuttle.')
  })

  test('says nothing of the opener for a publish recorded before it was kept', () => {
    const html = published(undefined)

    expect(html).toContain('Proposed by')
    expect(html).not.toContain('Opened as')
  })
})

describe('the publish card once publishing failed', () => {
  const failed = card({
    decision: { answer: 'publish', ts: 0 },
    publish: { status: 'failed', error: 'GitHub would not open the pull request as you (403).' },
  })

  test('says why and offers to try again', () => {
    const html = draw(failed, linked)

    expect(html).toContain('GitHub would not open the pull request as you (403).')
    expect(html).toContain('Try again')
    expect(html).toContain('Nothing is published until you approve it.')
  })

  test('does not offer it to someone who can only read the session', () => {
    expect(draw(failed, linked, true)).not.toContain('Try again')
  })
})
