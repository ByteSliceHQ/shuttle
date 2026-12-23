import { describe, expect, test } from 'bun:test'

import type { ReactNode } from 'react'

import { Artifacts, Browser, Shuttle, useArtifactTabs, useBrowser } from '../index'
import {
  ENGINEER,
  memoryStorage,
  replayedSession,
  sessionEvents,
} from '../testing/replayed-session'

// These read a browser as it first draws, before its page connects: what is there once it has
// (the marking tools, the agents' access) needs a real one.

const opened = (at: number, file: string) => ({
  at,
  type: 'shuttle.preview.opened',
  threadId: ENGINEER,
  payload: { by: ENGINEER, file },
})

const none = await replayedSession('o-org1-none', sessionEvents())
const one = await replayedSession('o-org1-one', sessionEvents(opened(10, 'site/index.html')))

const two = await replayedSession(
  'o-org1-two',
  sessionEvents(opened(10, 'site/index.html'), opened(20, 'site/about.html')),
)

const bare: ReactNode = (
  <>
    <Browser.Back />
    <Browser.Forward />
    <Browser.Reload />
    <Browser.Address />
    <Browser.PageName />
    <Browser.Sizes />
    <Browser.OpenExternally />
    <Browser.Source />
    <Browser.Download />
    <Browser.Saved />
    <Browser.Comment />
    <Browser.Tools />
    <Browser.Review />
    <Browser.Note />
    <Browser.AgentAccess />
    <Browser.AgentRead />
  </>
)

/** What the parts know, as a host's own part reads it. */
function Known() {
  const { name, pages, back, tools } = useBrowser()

  return [
    name,
    `${pages.length} pages`,
    back === null ? 'no way back' : 'back',
    tools === null ? 'no tools' : 'tools',
  ].join(', ')
}

const follows = (id: string) => (
  <Browser.Root id={id}>
    <Known />
  </Browser.Root>
)

const told = (id: string) => (
  <Browser.Root id={id} target="file:site/index.html" onTarget={() => {}}>
    <Known />
  </Browser.Root>
)

const pages = (id: string) => (
  <Browser.Root id={id}>
    <Browser.Pages />
  </Browser.Root>
)

const source = (id: string) => (
  <Browser.Root id={id}>
    <Browser.Source />
  </Browser.Root>
)

const page = (empty?: ReactNode) => (id: string) => (
  <Browser.Root id={id}>
    <Browser.Page empty={empty} />
  </Browser.Root>
)

/** A host's own tabs, with nothing of Shuttle's in them. */
function OwnTabs() {
  const { tabs, launchers } = useArtifactTabs()

  return (
    <ul>
      {tabs.map((tab) => (
        <li key={tab.id}>{tab.active ? `[${tab.label}]` : tab.label}</li>
      ))}
      {launchers.map((launcher) => (
        <li key={launcher.kind}>+{launcher.label}</li>
      ))}
    </ul>
  )
}

const tab = (tabId: string, kind: string) => ({
  tabId,
  kind,
  title: tabId,
  target: '',
  openedAt: 0,
})

describe('Browser', () => {
  test('its parts carry no class and no style', () => {
    const html = one.page((id) => (
      <Browser.Root id={id} onSource={() => {}}>
        {bare}
      </Browser.Root>
    ))

    expect(html).toStartWith('<div><button')
    expect(html).toContain('aria-label="Browser address"')
    expect(html).toContain('Open source')
    expect(html).not.toMatch(/ (?:class|style)=/)
  })

  test('shows the page the agents opened last, unless told which', () => {
    expect(none.page(follows)).toBe('<div>, 0 pages, no way back, no tools</div>')

    expect(two.page(follows)).toContain('site/about.html, 2 pages')

    expect(two.page(told)).toContain('site/index.html, 2 pages')
  })

  test('offers a choice of pages once there are two', () => {
    expect(one.page(pages)).toBe('<div></div>')
    expect(two.page(pages)).toContain('aria-label="Page"')
  })

  test('has no source to show without a host that shows it', () => {
    expect(one.page(source)).toBe('<div></div>')
  })

  test('says there is no page yet, or what the host says', () => {
    expect(none.page(page())).toContain('Nothing to preview yet')
    expect(none.page(page(<p>On its way</p>))).toContain('<p>On its way</p>')
    expect(none.page(page(<Browser.Start />))).toContain('Open a preview')
  })

  test('throws outside its root, saying what is missing', () => {
    expect(() => none.page(() => <Browser.Back />)).toThrow('Browser.Root')
  })
})

describe('Shuttle.Artifact', () => {
  test('has the page’s name over a browser, the whole bar, or nothing', () => {
    const named = one.page((id) => <Shuttle.Artifact id={id} kind="browser" />)

    expect(named).toContain('title="site/index.html"')
    expect(named).toContain('aria-label="Reload"')
    expect(named).not.toContain('Browser address')

    const unnamed = one.page((id) => (
      <Shuttle.Artifact id={id} kind="browser" toolbar={<Shuttle.PageBar name={null} />} />
    ))

    expect(unnamed).not.toContain('title="site/index.html"')
    expect(unnamed).toContain('aria-label="Reload"')

    const whole = one.page((id) => (
      <Shuttle.Artifact id={id} kind="browser" toolbar={<Shuttle.BrowserBar />} />
    ))

    expect(whole).toContain('aria-label="Browser address"')

    const alone = one.page((id) => <Shuttle.Artifact id={id} kind="browser" toolbar={null} />)

    expect(alone).not.toContain('<button')
  })

  test('has no bar until there is a page', () => {
    const html = none.page((id) => <Shuttle.Artifact id={id} kind="browser" empty={<p>Soon</p>} />)

    expect(html).toContain('<p>Soon</p>')
    expect(html).not.toContain('<button')
  })
})

describe('Artifacts', () => {
  test('gives a host the tabs, and shows the active one', () => {
    const local = memoryStorage()

    local.setItem(
      'shuttle.tabs:o-org1-none',
      JSON.stringify({
        order: ['a', 'b'],
        tabs: { a: tab('a', 'plan'), b: tab('b', 'browser') },
      }),
    )

    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true })

    try {
      const html = none.session(
        <>
          <OwnTabs />
          <Artifacts.Panel toolbar={<i>my bar</i>} empty={<p>Nothing open</p>} />
        </>,
      )

      expect(html).toMatch(/<li>(?:\[a\]<\/li><li>b|a<\/li><li>\[b\])<\/li>/)
      expect(html).toContain('<li>+Browser</li>')
      expect(html).toContain('data-artifact-tab="b"')
      expect(html).toContain('<i>my bar</i>')
      expect(html).not.toContain('Nothing open')
    } finally {
      if (before === undefined) {
        Reflect.deleteProperty(globalThis, 'localStorage')
      } else {
        Object.defineProperty(globalThis, 'localStorage', before)
      }
    }
  })

  test('says what the host says while nothing is open', () => {
    expect(none.session(<Artifacts.Panel empty={<p>Nothing open</p>} />)).toBe(
      '<p>Nothing open</p>',
    )

    expect(none.session(<Artifacts.Panel />)).toBe('')
  })
})
