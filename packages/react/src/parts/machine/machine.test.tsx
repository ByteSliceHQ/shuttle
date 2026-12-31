import { describe, expect, test } from 'bun:test'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { MachineDeletion } from '@shuttle/api'

import {
  createShuttleHost,
  Machine,
  machineQuery,
  Shuttle,
  useMachine,
  type MachineValue,
  type ShuttleFetch,
} from '../../index'
import { identity, router } from '../../testing/replayed-session'
import { TooltipProvider } from '../../ui'
import { MachineContext } from './machine'
import { machineStanding } from './use-machine'

const REACHED = '1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d'
const RESET = '5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d1a2b3c4d'

const unsaved: MachineDeletion = {
  deleted: false,
  kept: {
    reason: 'unsaved',
    sessions: [
      { sessionId: 'o-org1-session_a', why: 'It is working.' },
      { sessionId: 'o-org1-session_b', why: 'Not in a repository Shuttle saves: notes.txt.' },
    ],
    repositories: [
      { name: 'web', why: 'It has commits that no save holds.', commits: [REACHED, RESET] },
    ],
  },
}

interface Backend {
  /** Whether there is a machine. Null for a backend from before it said. */
  deletable: boolean | null
  deletion: MachineDeletion | 'fails'
}

/** Someone's page, the backend it talks to, and what that was asked. */
async function person(state: Partial<Backend> = {}) {
  const backend: Backend = { deletable: true, deletion: { deleted: true }, ...state }
  const asked: string[] = []

  const fetch: ShuttleFetch = async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname

    if (path === '/capabilities') {
      return Response.json({ modules: ['connections'], previews: false, grants: false })
    }

    asked.push(`${request.method} ${path}`)

    if (request.method === 'DELETE') {
      if (backend.deletion === 'fails') {
        return Response.json(
          {
            defined: false,
            code: 'INTERNAL_SERVER_ERROR',
            status: 500,
            message: 'the disk did not answer',
          },
          { status: 500 },
        )
      }

      backend.deletable = !backend.deletion.deleted

      return Response.json(backend.deletion)
    }

    return backend.deletable === null
      ? Response.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 })
      : Response.json({ deletable: backend.deletable })
  }

  const host = createShuttleHost({ baseUrl: 'https://engine.test', fetch })
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })

  await client.query(machineQuery(host))

  const draw = (children: ReactNode) =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Shuttle.Provider host={host} router={router} identity={identity}>
          <TooltipProvider>{children}</TooltipProvider>
        </Shuttle.Provider>
      </QueryClientProvider>,
    )

  return { asked, draw }
}

/** Every part there is, in the order a page has them. */
const parts = (
  <>
    <Machine.Delete />
    <Machine.Confirm>
      <Machine.Losses />
      <Machine.Cancel />
      <Machine.ConfirmDelete />
    </Machine.Confirm>
    <Machine.Outcome />
    <Machine.Unsaved />
    <Machine.NextStep />
  </>
)

const bare = <Machine.Root>{parts}</Machine.Root>

type Press = 'ask' | 'cancel' | 'confirm'

/** The parts after some presses, one at a time, each on what the last one left. */
function After({ presses }: { presses: Press[] }) {
  const machine: MachineValue = useMachine()
  const next = presses.shift()

  if (next !== undefined) {
    machine[next]()
  }

  return <MachineContext value={machine}>{parts}</MachineContext>
}

/** The words on the buttons there are. */
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)</g)].map((found) => found[1])

const deletions = (asked: readonly string[]) =>
  asked.filter((request) => request === 'DELETE /workspace/machine').length

/** Someone who confirmed, once the backend has answered. */
async function confirmed(state: Partial<Backend>) {
  const someone = await person(state)

  someone.draw(<After presses={['ask', 'confirm']} />)
  await Bun.sleep(5)

  return someone
}

describe('Machine', () => {
  test('says which files are not saved, before anything is deleted', async () => {
    const { draw, asked } = await person({})
    const text = draw(<After presses={['ask']} />)

    expect(text).toContain('.env files')
    expect(text).toContain('such as a stash or a commit on another branch, the machine is kept')
    expect(text).toContain('deleted without a check: checkpoints,')
    expect(text).toContain('dropped in a rebase')
    expect(deletions(asked)).toBe(0)
  })

  test('is not there for someone with no cloud machine', async () => {
    const { draw, asked } = await person({ deletable: false })

    expect(draw(bare)).toBe('')
    expect(draw(<Shuttle.CloudMachine />)).toBe('')
    expect(asked).toEqual(['GET /workspace/machine'])
  })

  test('is not there where the backend is from before it said', async () => {
    const { draw } = await person({ deletable: null })

    expect(draw(bare)).toBe('')
  })

  test('has one button to begin with, and no look of its own', async () => {
    const { draw } = await person()

    expect(draw(bare)).toBe(
      '<section data-status="ready"><button type="button">Delete machine</button></section>',
    )
  })

  test('asks before it deletes, and says what goes', async () => {
    const { draw, asked } = await person()
    const html = draw(<After presses={['ask']} />)

    expect(buttons(html)).toEqual(['Delete machine', 'Cancel', 'Delete machine'])
    expect(html).toContain('everything on its disk are deleted')
    expect(html).toContain('signed out of your coding agents')
    await Bun.sleep(5)
    expect(deletions(asked)).toBe(0)
  })

  test('deletes nothing when the person changes their mind', async () => {
    const { draw, asked } = await person()

    expect(buttons(draw(<After presses={['ask', 'cancel']} />))).toEqual(['Delete machine'])
    await Bun.sleep(5)
    expect(deletions(asked)).toBe(0)
  })

  test('is deleted once, however often it is pressed, and shown under way from any page', async () => {
    const { draw, asked } = await person()

    draw(<After presses={['ask', 'confirm', 'confirm']} />)

    // Another page of the same person's, drawn while the first request is out.
    const html = draw(bare)

    expect(html).toContain('<section data-status="deleting">')
    expect(html).toContain('<button type="button" disabled="">')
    expect(html).toContain('Saving the work of your sessions')

    draw(<After presses={['ask', 'confirm']} />)
    await Bun.sleep(5)
    expect(deletions(asked)).toBe(1)
  })

  test('says it is deleted, with nothing left to press', async () => {
    const { draw } = await confirmed({})

    expect(draw(bare)).toBe(
      '<section data-status="deleted"><p data-status="deleted" role="status">' +
        'Your cloud machine and its disk are deleted.</p></section>',
    )
  })

  test('names each session and repository that kept it, with why and a link to the session, and can be tried again', async () => {
    const { draw } = await confirmed({ deletion: unsaved })
    const html = draw(bare)

    expect(html).toContain('<section data-status="kept">')
    expect(buttons(html)).toEqual(['Delete machine'])

    expect(html.replaceAll('<!-- -->', '')).toContain(
      '<ul><li><a href="/session" dir="auto">o-org1-session_a</a> It is working.</li>' +
        '<li><a href="/session" dir="auto">o-org1-session_b</a> ' +
        'Not in a repository Shuttle saves: notes.txt.</li>' +
        '<li><span dir="auto">web</span> It has commits that no save holds.</li></ul>',
    )

    const styled = draw(<Shuttle.CloudMachine />)

    expect(styled).toContain('o-org1-session_a</a>')
    expect(styled).toContain('It is working.')
    expect(styled).toContain('web</span>')

    // What to do about the repository: with these commits, where nobody else can read them.
    for (const page of [html, styled]) {
      expect(page).toContain('commits and stashes in web, open a session on it that only you can')
      expect(page).toContain('and at no others: 1a2b3c4d5e6f, 5e6f7a8b9c0d.')
      // A branch named after another that is checked out is in no save.
      expect(page).toContain('after this session’s own branch')
      expect(page).not.toContain('the branch you are on')
      expect(page).toContain('Sharing that session later shares everything put in it.')
    }
  })

  test('gives an agent nothing to look for where no commit is named', async () => {
    const { draw } = await confirmed({
      deletion: {
        deleted: false,
        kept: {
          reason: 'unsaved',
          sessions: [],
          repositories: [{ name: 'web', why: 'It has tags that no save holds.', commits: [] }],
        },
      },
    })

    const html = draw(bare)

    expect(html).toContain('is for the session that made it to save and remove')
    expect(html).not.toContain('tell the agent')
  })

  test('says so when something at work in it kept it', async () => {
    const { draw } = await confirmed({ deletion: { deleted: false, kept: { reason: 'in-use' } } })
    const html = draw(bare)

    expect(html).toContain('something is using it')
    expect(html).not.toContain('tell the agent')
    expect(html).not.toContain('<ul')
  })

  test('says why when it could not be deleted, and can be tried again', async () => {
    const { draw } = await confirmed({ deletion: 'fails' })
    const html = draw(bare)

    expect(html).toContain('could not be deleted: the disk did not answer')
    expect(buttons(html)).toEqual(['Delete machine'])
  })
})

describe('machineStanding', () => {
  const deleted = { status: 'success', outcome: { deleted: true }, error: '' } as const

  test('a read that failed is neither a machine nor none', () => {
    expect(machineStanding({ deletable: undefined, error: 'no answer' }, undefined)).toEqual({
      status: 'unknown',
      error: 'no answer',
    })
  })

  test('what was read before holds when reading it again fails', () => {
    expect(machineStanding({ deletable: true, error: 'no answer' }, undefined).status).toBe('ready')
  })

  test('a machine made since the last was deleted can be deleted too', () => {
    expect(machineStanding({ deletable: true, error: undefined }, deleted).status).toBe('ready')
  })
})
