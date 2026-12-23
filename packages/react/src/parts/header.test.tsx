import { describe, expect, test } from 'bun:test'

import type { ReactNode } from 'react'

import { Header, Shuttle } from '../index'
import { ENGINEER, replayedSession, sessionEvents } from '../testing/replayed-session'

const { session } = await replayedSession('o-org1-header', sessionEvents())

/** The engineer's own timeline, kept by the host. */
const inEngineer = { thread: ENGINEER, onThreadChange: () => {} }

/** The simple parts together, which is most of a header. */
const bare: ReactNode = (
  <Header.Root>
    <Header.Folder />
    <Header.Title />
    <Header.Trail />
    <Header.Leave />
    <Header.Status />
    <Header.Connection />
    <Header.Reviewed />
    <Header.OpenCommands />
    <Header.ToggleEvents />
    <Header.CopyId />
  </Header.Root>
)

describe('Header', () => {
  test('its parts carry no class and no style', () => {
    for (const html of [session(bare), session(bare, inEngineer)]) {
      expect(html).toStartWith('<header>')
      expect(html).not.toMatch(/ (?:class|style)=/)
    }
  })

  test('names the session at its top, and the way back out inside an agent’s timeline', () => {
    const top = session(bare)

    expect(top).toContain('>Ship the form</h1>')
    expect(top).not.toContain('<nav')
    expect(top).not.toContain('Back')

    const inside = session(
      <Header.Root>
        <Header.Title />
        <Header.Trail />
      </Header.Root>,
      inEngineer,
    )

    expect(inside).toBe(
      '<header><nav aria-label="Open thread">' +
        '<button type="button" aria-label="Back">Back</button>' +
        '<button type="button">Ship the form</button>' +
        '<h1>engineer</h1></nav></header>',
    )
  })

  test('gives the steps of the trail to a host that draws them itself', () => {
    const html = session(
      <Header.Trail render={<div />}>
        {(steps) => steps.map((step) => (step.current ? step.label : `${step.label} / `))}
      </Header.Trail>,
      inEngineer,
    )

    expect(html).toBe('<div aria-label="Open thread">Ship the form / engineer</div>')
  })

  test('says nothing of what does not apply', () => {
    // No folder, nothing reviewed or published, and nobody to watch it.
    const html = session(
      <>
        <Header.Folder />
        <Header.Reviewed />
        <Header.Pulls />
        <Header.Publish />
        <Header.Leave />
      </>,
    )

    expect(html).toBe('')

    expect(
      session(
        <>
          <Header.Place />
          <Header.Share />
          <Header.Publish />
        </>,
        { readOnly: true },
      ),
    ).toBe('')
  })

  test('puts the host’s element in the place of what opens a widget, with none of Shuttle’s classes', () => {
    const own = session(<Header.Worktree className="mine" />)

    expect(own).toMatch(/class="[^"]*inline-flex[^"]* mine"/)

    const theirs = session(
      <Header.Worktree className="mine" render={<button type="button" className="theirs" />} />,
    )

    expect(/<button[^>]*>/.exec(theirs)?.[0]).toMatch(/class="(?:theirs mine|mine theirs)"/)
    expect(theirs).toContain('aria-label="Session worktree"')
  })

  test('Shuttle’s own header is made of them', () => {
    const html = session(<Shuttle.SessionHeader trailing={<i>end</i>} />)

    expect(html).toContain('>Ship the form</h1>')
    expect(html).toContain('aria-label="More session actions"')
    expect(html).toContain('<i>end</i>')
    expect(session(<Shuttle.SessionHeader menu={null} />)).not.toContain('More session actions')
  })

  test('Shuttle’s arrangement takes another in its place, or none', () => {
    const mine = session(<Shuttle.SessionLayout header={<Header.Root>mine</Header.Root>} />)

    expect(mine).toContain('<header>mine</header>')
    expect(mine).not.toContain('More session actions')

    // The header is the only heading with the session's name.
    expect(session(<Shuttle.SessionLayout header={null} />)).not.toContain('>Ship the form</h1>')
  })
})
