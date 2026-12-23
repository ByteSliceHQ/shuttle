import { describe, expect, test } from 'bun:test'

import { Agents, Shuttle, useAgent, useAgents, type AgentRowProps } from '../../index'
import { ENGINEER, replayedSession, ROOT, sessionEvents } from '../../testing/replayed-session'

const HELPER = 'thr_helper'
const DONE = 'thr_done'
const REFLECTOR = 'thr_reflector'

function started(threadId: string, definitionName: string, parentThreadId: string) {
  return {
    at: 3,
    type: 'runtime.thread.started',
    threadId,
    parentThreadId,
    payload: {
      threadId,
      kind: 'agent',
      definitionName,
      definitionVersion: 'v1',
      input: {},
      parentThreadId,
    },
  }
}

const { session } = await replayedSession(
  'o-org1-agents',
  sessionEvents(
    started(HELPER, 'worker', ENGINEER),
    started(DONE, 'worker', ENGINEER),
    started(REFLECTOR, 'reflector', ROOT),
    { at: 4, type: 'agent.turn.started', threadId: HELPER, payload: { turn: 1 } },
    { at: 5, type: 'runtime.thread.completed', threadId: DONE, payload: { output: {} } },
  ),
)

const nothingYet = await replayedSession('o-org1-agents-none', sessionEvents().slice(0, 1))

const inEngineer = { thread: ENGINEER, onThreadChange: () => {} }
const inReflector = { thread: REFLECTOR, onThreadChange: () => {} }

function Line({ agent }: AgentRowProps) {
  return (
    <Agents.Row agent={agent}>
      <Agents.Toggle />
      <Agents.Item>
        <Agents.Name />
      </Agents.Item>
      <Agents.Role />
      <Agents.Activity />
      <Agents.EventCount />
      <Agents.Stop />
    </Agents.Row>
  )
}

/** Parts of a host's own, made from the hooks. */
function Depth() {
  return <b>{useAgent().level}</b>
}

function Names() {
  return useAgents().agents.map((agent) => (
    <Agents.Row key={agent.threadId} agent={agent} render={<i />} title={undefined}>
      <Depth />
    </Agents.Row>
  ))
}

function count(html: string, pattern: RegExp): number {
  return html.match(pattern)?.length ?? 0
}

describe('Agents', () => {
  test('its parts carry no class and no style', () => {
    const html = session(
      <Agents.Root>
        <Agents.Count />
        <Agents.All />
        <Agents.Rows row={Line} />
        <Agents.System />
      </Agents.Root>,
      inEngineer,
    )

    expect(html).toStartWith('<aside aria-label="Agents"><span>5</span>')
    expect(html).not.toMatch(/ (?:class|style)=/)
  })

  test('a row says what its agent is, where it stands and what it does', () => {
    const html = session(
      <Agents.Root>
        <Agents.Rows>
          {(agent) =>
            agent.threadId === HELPER ? (
              <Agents.Row agent={agent} title="Mine">
                <Agents.Name /> <Agents.Activity />
              </Agents.Row>
            ) : null
          }
        </Agents.Rows>
      </Agents.Root>,
    )

    expect(html).toMatch(
      /^<aside aria-label="Agents"><div data-level="3" data-activity="(\w+)" title="Mine"><span>[^<]+<\/span> <span data-activity="\1">[^<]+<\/span><\/div><\/aside>$/,
    )
  })

  test('marks the agent whose timeline is open, or the session as a whole', () => {
    const list = (
      <Agents.Root>
        <Agents.All />
        <Agents.Rows row={Line} />
      </Agents.Root>
    )

    expect(session(list)).toContain('<button type="button" data-selected="">All agents</button>')
    expect(session(list, inEngineer)).toContain('<button type="button">All agents</button>')
    expect(count(session(list, inEngineer), /<div [^>]*data-selected=""/g)).toBe(1)
  })

  test('stops what is at work, and nothing in a session that is only watched', () => {
    const list = (
      <Agents.Root>
        <Agents.Rows row={Line} />
      </Agents.Root>
    )

    // The engineer and the helper under it: not the session itself, nor the one that has ended.
    expect(count(session(list), />Stop<\/button>/g)).toBe(2)
    expect(session(list)).toMatch(/aria-label="Stop [^"]+ and the agents under it"/)
    expect(session(list, { readOnly: true })).not.toContain('Stop')
  })

  test('keeps the housekeeping agents as a group, open while one of them is selected', () => {
    const list = (
      <Agents.Root>
        <Agents.System>{({ count: agents, open }) => `${agents} ${open}`}</Agents.System>
        <Agents.Rows system>{(agent) => <i>{agent.definitionName}</i>}</Agents.Rows>
      </Agents.Root>
    )

    expect(session(list)).toMatch(/aria-expanded="false"[^>]*>1 false<\/button><\/aside>$/)

    expect(session(list, inReflector)).toMatch(
      /data-open="" aria-expanded="true"[^>]*>1 true<\/button><i>reflector<\/i><\/aside>$/,
    )

    expect(
      session(
        <Agents.Root>
          <Agents.Rows>{(agent) => <i>{agent.definitionName}</i>}</Agents.Rows>
        </Agents.Root>,
      ),
    ).not.toContain('reflector')
  })

  test('is a tree with one tab stop in Agents.Tree, and plain buttons outside of one', () => {
    const tree = session(
      <Agents.Root>
        <Agents.Tree>
          <Agents.All />
          <Agents.Rows row={Line} />
          <Agents.System />
        </Agents.Tree>
      </Agents.Root>,
      inEngineer,
    )

    expect(tree).toContain('<div role="tree" aria-label="Agents" tabindex="0">')
    expect(count(tree, /tabindex="0"/g)).toBe(1)
    expect(count(tree, /role="treeitem"/g)).toBe(6)
    expect(count(tree, /aria-selected="true"/g)).toBe(1)
    expect(tree).toMatch(/role="treeitem" aria-level="3" aria-selected="false" tabindex="-1"/)

    const list = session(
      <Agents.Root>
        <Agents.Rows row={Line} />
      </Agents.Root>,
    )

    expect(list).not.toMatch(/role="tree|aria-level|tabindex/)
  })

  test('a row can be all one button, such as a card', () => {
    const html = session(
      <Agents.Root render={<section />}>
        <Agents.Rows>
          {(agent) => (
            <Agents.Row agent={agent} render={<Agents.Item />} className="card">
              <Agents.Name />
            </Agents.Row>
          )}
        </Agents.Rows>
      </Agents.Root>,
    )

    expect(html).toStartWith('<section aria-label="Agents"><button type="button"')
    expect(count(html, /<button [^>]*class="card"/g)).toBe(4)
    expect(html).not.toContain('<div')
  })

  test('says so before there is an agent, and counts none', () => {
    expect(
      nothingYet.session(
        <Agents.Root>
          <Agents.Count />
          <Agents.Rows row={Line} empty="Nobody yet" />
          <Agents.System />
        </Agents.Root>,
      ),
    ).toBe('<aside aria-label="Agents">Nobody yet</aside>')
  })

  test('its hooks have the same for a part of the host’s own', () => {
    const html = session(
      <Agents.Root>
        <Names />
      </Agents.Root>,
    )

    expect(html.match(/<b>\d<\/b>/g)).toEqual(['<b>1</b>', '<b>2</b>', '<b>3</b>', '<b>3</b>'])
  })
})

describe('Shuttle.Agents', () => {
  test('sets each agent in by its depth, and lights the one that is open', () => {
    const html = session(<Shuttle.Agents onClose={() => {}} />, inEngineer)

    expect(html).toStartWith(
      '<aside aria-label="Agents" class="bg-sidebar flex h-full min-h-0 flex-col">',
    )

    expect((html.match(/padding-left:\d+px/g) ?? []).join(' ')).toBe(
      'padding-left:4px padding-left:18px padding-left:32px padding-left:32px padding-left:18px',
    )

    expect(count(html, /bg-accent text-foreground/g)).toBe(1)
    expect(html).toContain('aria-label="Close agents"')
    expect(html).toContain('All threads')
  })

  test('has no way to stop an agent in a session that is only watched', () => {
    expect(session(<Shuttle.Agents />)).toContain('aria-label="Stop ')
    expect(session(<Shuttle.Agents />, { readOnly: true })).not.toContain('aria-label="Stop ')
  })
})
