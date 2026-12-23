import { describe, expect, test } from 'bun:test'

import type { PullRequestOpeners } from '@shuttle/api'
import type { JsonValue } from '@swirls/looms/core'

import { Publish, Shuttle, usePublishState, type PublishValue } from '../../index'
import type { ReplayEvent } from '../../replay/session-replay'
import { asking } from '../../testing/asking'
import { ENGINEER } from '../../testing/replayed-session'
import type { QuestionItem } from './kind'

type Proposed = Record<string, string | boolean>

const change = { title: 'feat: a change', body: 'Why' }

function proposed(fields: Proposed, approvalId = 'pr_publish_1'): ReplayEvent {
  return {
    at: 3,
    type: 'approval.requested',
    threadId: ENGINEER,
    payload: {
      approvalId,
      title: 'Publish pull requests?',
      actions: [],
      schema: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(fields).map(([name, value]) => [name, { default: value }]),
        ),
      },
    },
  }
}

function decided(outcome: 'approve' | 'reject'): ReplayEvent {
  return {
    at: 4,
    type: 'approval.decided',
    threadId: ENGINEER,
    payload: { approvalId: 'pr_publish_1', actionId: 'x', outcome },
  }
}

function published(outcome: Record<string, JsonValue>): ReplayEvent {
  return {
    at: 5,
    type: 'shuttle.pr.published',
    threadId: ENGINEER,
    payload: { approvalId: 'pr_publish_1', pulls: [], ...outcome },
  }
}

const failed: ReplayEvent = {
  at: 5,
  type: 'shuttle.pr.publish_failed',
  threadId: ENGINEER,
  payload: { approvalId: 'pr_publish_1', error: 'GitHub said no (403).' },
}

const pull = {
  fullName: 'acme/shop',
  number: 7,
  url: 'https://github.com/acme/shop/pull/7',
  draft: true,
  outcome: 'opened',
}

const branch = {
  layer: 1,
  branch: 'agent/one',
  parentBranch: 'main',
  review: { kind: 'branch' },
  outcome: 'opened',
  remoteSha: 'abcdef0123',
  publishedTree: 't',
}

const linked = { you: { login: 'octocat' }, connectable: true }

/** A session that proposed to publish, opened by someone GitHub knows as `openers` says. */
async function publishing(events: readonly ReplayEvent[], openers?: PullRequestOpeners) {
  const asked = await asking(...events)

  if (openers !== undefined) {
    asked.client.setQueryData(
      asked.host.api.sessions.pullRequestOpener.queryOptions({ input: { id: asked.id } }).queryKey,
      openers,
    )
  }

  return asked
}

/** A host's own card, the same for every kind of proposal and all that comes of one. */
const plain = (item: QuestionItem) => (
  <Publish.Root key={item.id} item={item}>
    <Publish.Heading />
    <Publish.Updates />
    <Publish.StacksOn />
    <Publish.ForceUpdates />
    <Publish.Title />
    <Publish.Body />
    <Publish.OpenAs />
    <Publish.ConnectGithub />
    <Publish.Discard />
    <Publish.Draft />
    <Publish.Publish />
    <Publish.Update />
    <Publish.Pending />
    <Publish.Results />
    <Publish.Error />
    <Publish.TryAgain />
    <Publish.TryAgainError />
  </Publish.Root>
)

const card = (item: QuestionItem) => <Shuttle.QuestionCard key={item.id} item={item} />

function Take({ take }: { take: (publish: PublishValue) => void }) {
  take(usePublishState())

  return null
}

/** Reads what a proposal's parts read. */
const take =
  (then: (publish: PublishValue) => void, fallbackTitle?: string) => (item: QuestionItem) => (
    <Publish.Root key={item.id} item={item} fallbackTitle={fallbackTitle}>
      <Take take={then} />
    </Publish.Root>
  )

/** The words on the buttons there are. */
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)</g)].map((found) => found[1])

describe('Publish', () => {
  test('is a new pull request to put in words, with no look of its own', async () => {
    const { draw } = await publishing([proposed(change)], linked)
    const html = draw(plain)

    expect(html).not.toMatch(/ (?:class|style)=/)
    expect(html).toStartWith('<div data-status="proposed" data-approval-id="pr_publish_1">')
    expect(html).toContain('<span>Publish pull requests</span>')
    expect(html).toContain('<input aria-label="Title" value="feat: a change"/>')
    expect(html).toContain('<textarea aria-label="Description">Why</textarea>')
    expect(html).toMatch(/<div[^>]*role="radiogroup"[^>]*aria-label="Open as"/)
    expect(html).toMatch(/data-picked=""[^>]*aria-checked="true"[^>]*>@octocat</)
    expect(buttons(html)).toEqual(['@octocat', 'Shuttle', 'Discard', 'Publish as draft', 'Publish'])
  })

  test('offers an update where the work was published before, and no choice of who opens it', async () => {
    const { draw } = await publishing(
      [
        proposed({
          ...change,
          existingPullLabel: 'acme/shop#7',
          existingPullUrl: pull.url,
          parentPullLabel: 'acme/shop#6',
          restackLabel: '#8, #9',
        }),
      ],
      linked,
    )

    const html = draw(plain)

    expect(buttons(html)).toEqual(['Discard', 'Push update'])
    expect(html).toContain('<span>Update acme/shop#7</span>')
    expect(html).toContain(`<p>Pushes to <a href="${pull.url}"`)
    expect(html).toContain('<p>Stacks on acme/shop#6</p>')
    expect(html).toContain('<p>Will force-update #8, #9</p>')
  })

  test('publishes a branch, or updates one, where there are no pull requests', async () => {
    const fresh = await publishing([proposed({ ...change, branchOnly: true })], linked)

    const again = await publishing(
      [proposed({ ...change, branchOnly: true, existingBranch: 'agent/one' })],
      linked,
    )

    expect(buttons(fresh.draw(plain))).toEqual(['Discard', 'Publish'])
    expect(buttons(again.draw(plain))).toEqual(['Discard', 'Push update'])
    expect(again.draw(plain)).toContain('<p>Pushes to agent/one</p>')
  })

  test('says how to open it as oneself only to someone who could', async () => {
    const could = await publishing([proposed(change)], { you: null, connectable: true })
    const cannot = await publishing([proposed(change)], { you: null, connectable: false })

    expect(could.draw(plain)).toContain('<a href="/github">Connect GitHub</a>')
    expect(could.draw(plain)).not.toContain('role="radio"')
    expect(cannot.draw(plain)).not.toMatch(/Connect GitHub|role="radio"/)
  })

  test('cannot be decided by someone who only watches', async () => {
    const { draw, signals } = await publishing([proposed(change)], linked)

    expect(draw(plain, true)).toMatch(/<button type="button" disabled="">Publish</)

    draw(
      take((publish) => publish.decide('publish')),
      true,
    )

    await Bun.sleep(0)
    expect(signals).toEqual([])
  })

  test('sends the decision, and none that this proposal does not have', async () => {
    const { draw, signals } = await publishing([proposed(change)], linked)

    draw(take((publish) => publish.decide('update')))
    draw(take((publish) => publish.decide('draft')))
    draw(take((publish) => publish.decide('discard')))
    await Bun.sleep(0)

    expect(signals.map(({ input }) => input['choice'])).toEqual([
      {
        actionId: 'draft',
        outcome: 'approve',
        payload: { title: 'feat: a change', body: 'Why', draft: true, openAs: 'you' },
      },
      { actionId: 'discard', outcome: 'reject' },
    ])
  })

  test('gives a pull request with no title the host’s, or the session’s own', async () => {
    const { draw, signals } = await publishing([proposed({ body: 'Why' })])

    draw(take((publish) => publish.decide('publish')))
    draw(take((publish) => publish.decide('publish'), 'Changes from Larkspur'))
    await Bun.sleep(0)

    expect(signals.map(({ input }) => input['choice'])).toMatchObject([
      { payload: { title: 'Ship the form' } },
      { payload: { title: 'Changes from Larkspur' } },
    ])
  })

  test('says what is going on, then what was opened', async () => {
    const waiting = await publishing([proposed(change), decided('approve')])

    expect(waiting.draw(plain)).toBe(
      '<div data-status="publishing" data-approval-id="pr_publish_1">' +
        '<span>Publish approved</span>' +
        '<p>Committing changes and opening pull requests…</p></div>',
    )

    const done = await publishing([
      proposed(change),
      decided('approve'),
      published({ pulls: [pull], repo: 'r', repoLabel: 'notes', layers: [branch] }),
    ])

    expect(done.draw(plain)).toBe(
      '<div data-status="published" data-approval-id="pr_publish_1">' +
        '<span>Opened 1 pull request, published branch</span>' +
        `<ul><li><a href="${pull.url}" target="_blank" rel="noreferrer">acme/shop#7</a></li>` +
        '<li>notes agent/one</li></ul></div>',
    )

    const kinds = done.draw((item) => (
      <Publish.Root key={item.id} item={item}>
        <Publish.Results>{(result) => <li>{result.kind}</li>}</Publish.Results>
      </Publish.Root>
    ))

    expect(kinds).toContain('<ul><li>pull</li><li>branch</li></ul>')
  })

  test('has nothing left to press once it is discarded', async () => {
    const { draw } = await publishing([proposed(change), decided('reject')], linked)

    expect(draw(plain)).toBe(
      '<div data-status="discarded" data-approval-id="pr_publish_1">' +
        '<span>Pull requests discarded</span></div>',
    )
  })

  test('says why it failed, and asks again only from the latest', async () => {
    const latest = await publishing([proposed(change), decided('approve'), failed])
    const html = latest.draw(plain)

    // It may have failed long ago, so a screen reader is not interrupted with it.
    expect(html).toContain('<p>GitHub said no (403).</p>')
    expect(buttons(html)).toEqual(['Try again'])
    expect(buttons(latest.draw(plain, true))).toEqual([])

    const superseded = await publishing([
      proposed(change),
      decided('approve'),
      failed,
      { ...proposed(change, 'pr_publish_2'), at: 6 },
    ])

    expect(buttons(superseded.draw(plain))).not.toContain('Try again')
  })
})

/** The label of the option that is checked in the "Open as" choice, if it is drawn. */
function checked(html: string): string | null {
  return /role="radio" aria-checked="true"[^>]*>([^<]*)</.exec(html)?.[1] ?? null
}

/** Shuttle's card once a pull request is open, by whoever GitHub says. */
async function opened(openedBy: string | undefined): Promise<string> {
  const pulls = [openedBy === undefined ? pull : { ...pull, openedBy }]

  const { draw } = await publishing(
    [proposed(change), decided('approve'), published({ pulls })],
    linked,
  )

  return draw(card).replaceAll('<!-- -->', '')
}

describe('Shuttle’s card for a proposal to publish', () => {
  test('starts on the person approving it, named by their GitHub login', async () => {
    const { draw } = await publishing([proposed(change)], linked)
    const html = draw(card)

    expect(html).toContain('Needs approval')
    expect(html).toContain('Open as')
    expect(checked(html)).toBe('@octocat')
    expect(html).toContain('>Shuttle</button>')
    expect(html).toContain('You open the pull request; Shuttle authors the commits.')
  })

  test('tells someone with no GitHub account connected why Shuttle opens it', async () => {
    const { draw } = await publishing([proposed(change)], { you: null, connectable: true })
    const html = draw(card)

    expect(html).not.toContain('role="radio"')
    expect(html).toContain('Shuttle will open this pull request')
    expect(html).toMatch(/<a[^>]*href="\/github"[^>]*>Connect GitHub<\/a>/)
  })

  test('does not ask who opens it before that is known, or where nobody does', async () => {
    const unknown = await publishing([proposed(change)])

    const update = await publishing(
      [proposed({ ...change, existingPullLabel: 'acme/shop#7' })],
      linked,
    )

    const store = await publishing([proposed({ ...change, branchOnly: true })], linked)
    const gone = await publishing([proposed(change), decided('approve')], linked)

    for (const { draw } of [unknown, update, store, gone]) {
      expect(draw(card)).not.toContain('Open as')
    }

    expect(update.draw(card)).toContain('and replaces its title and description')
  })

  test('says who proposed it and who opened it', async () => {
    const byPerson = await opened('octocat')

    expect(byPerson).toContain('Proposed by')
    expect(byPerson).toContain('Opened as @octocat.')
    expect(byPerson).toContain('>Draft</span>')
    expect(await opened('shuttle-codes[bot]')).toContain('Opened as Shuttle.')
    // A publish recorded before that was kept.
    expect(await opened(undefined)).not.toContain('Opened as')
  })

  test('says why it failed and offers to try again, to someone who can', async () => {
    const { draw } = await publishing([proposed(change), decided('approve'), failed], linked)

    expect(draw(card)).toContain('GitHub said no (403).')
    expect(draw(card)).toContain('Try again')
    expect(draw(card)).toContain('Nothing is published until you approve it.')
    expect(draw(card, true)).not.toContain('Try again')
  })
})
