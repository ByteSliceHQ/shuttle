import { describe, expect, test } from 'bun:test'

import type { ReactNode } from 'react'

import {
  eventFamilies,
  Events,
  Shuttle,
  useEvent,
  useEventFilter,
  useEvents,
  type EventRowColumns,
  type SessionEvent,
} from '../../index'
import { ENGINEER, replayedSession, sessionEvents } from '../../testing/replayed-session'
import { EventsStateContext, useEventsState } from './context'
import { listEvents } from './filter'

const events = sessionEvents(
  {
    at: 1_200,
    type: 'agent.tool_call.requested',
    threadId: ENGINEER,
    payload: { turn: 1, toolCall: { id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } } },
  },
  {
    at: 1_300,
    type: 'runtime.effect.attempt.started',
    threadId: ENGINEER,
    payload: { effectId: 'e1', attempt: 1 },
  },
)

const { session, page } = await replayedSession('o-org1-events', events)

/** The same kind of event, as a log of many sessions has them. */
function logged(runId: string, seq: number, over: Partial<SessionEvent> = {}): SessionEvent {
  return {
    id: `${runId}-${seq}`,
    runId,
    seq,
    ts: new Date(2026, 0, 1, 10, 0, seq).getTime(),
    type: 'agent.message',
    threadId: 'thr_1',
    payload: { message: { role: 'assistant', content: `Words ${seq}` } },
    origin: { type: 'system' },
    ...over,
  }
}

const log = [logged('run_a', 1), logged('run_b', 1), logged('run_b', 2)]

/** The rows without the scroller, which draws none where nothing has a height. */
function EveryRow({ children }: { children: (event: SessionEvent) => ReactNode }) {
  return useEvents().events.map((event) => <div key={event.id}>{children(event)}</div>)
}

/** What the reader has picked, which a page without a document has no way to press. */
function Picked({ index, children }: { index: number; children: ReactNode }) {
  const state = useEventsState()
  const selected = useEvents().events.at(index)

  return <EventsStateContext value={{ ...state, selected }}>{children}</EventsStateContext>
}

/** Parts of a host's own, made from the hooks. */
function Facts() {
  const { family, offset, selected } = useEvent()

  return <b>{[family, offset, selected].join(' ')}</b>
}

function Hidden() {
  return <i>{useEventFilter().hidden}</i>
}

const line = (event: SessionEvent) => (
  <Events.Row event={event}>
    <Events.Item />
    <Events.Seq />
    <Events.Time />
    <Events.Type />
    <Events.Family />
    <Events.Summary />
    <Events.Agent />
  </Events.Row>
)

describe('Events', () => {
  test('its parts carry no class and no style', () => {
    const html = session(
      <Events.Root>
        <Events.Count />
        <Events.Search />
        <Events.Families />
        <Events.ToggleDeltas />
        <Events.Scope />
        <Events.Follow />
        <EveryRow>{line}</EveryRow>
        <Picked index={0}>
          <Events.Detail>
            <Events.Type />
            <Events.CloseDetail />
          </Events.Detail>
        </Picked>
      </Events.Root>,
      { focusThread: ENGINEER },
    )

    expect(html).toContain('Close inspector')
    expect(html).toContain('Show all threads')
    expect(html).not.toMatch(/ (?:class|style)=/)
  })

  test('hides the bookkeeping of effects until it is asked for', () => {
    const html = session(
      <Events.Root>
        <Events.Count />
        <Events.Families />
      </Events.Root>,
    )

    expect(html).toContain('<span data-filtered="">5/6</span>')
    expect(html).toContain('<div role="group" aria-label="Event families">')
    expect(html).toContain('data-family="effect" aria-pressed="false">effect</button>')
    expect(html).toContain('data-family="agent" data-shown="" aria-pressed="true">agent</button>')
  })

  test('says whose events it lists, and nothing while they are everyone’s', () => {
    const scope = (
      <Events.Root>
        <Events.Scope>{({ threadId, label }) => `${threadId} ${label}`}</Events.Scope>
        <Events.Everyone />
        <Events.Count>{({ shown }) => shown}</Events.Count>
      </Events.Root>
    )

    expect(session(scope)).toBe('<div><span data-filtered="">5</span></div>')

    expect(session(scope, { focusThread: ENGINEER })).toMatch(
      new RegExp(
        `^<div><div>${ENGINEER} engineer</div><button [^>]*>Everyone</button><span [^>]*>2</span></div>$`,
        'i',
      ),
    )
  })

  test('has the time since the session began, and what an event is about', () => {
    const html = session(
      <Events.Root>
        <EveryRow>
          {(event) =>
            event.type === 'agent.tool_call.requested' ? (
              <Events.Row event={event}>
                <Events.Time />
                <Events.Summary>
                  {({ title, detail }) => (detail === undefined ? title : [title, '|', detail])}
                </Events.Summary>
                <Events.Agent />
              </Events.Row>
            ) : null
          }
        </EveryRow>
      </Events.Root>,
    )

    expect(html).toContain('<div data-family="agent"><span>+1.2s</span>')
    expect(html).toContain('read_file')
    expect(html).toMatch(/<span>engineer<\/span><\/div>/i)
  })

  test('has no details until an event is picked', () => {
    const detail = (
      <Events.Detail>
        <Events.Type />
      </Events.Detail>
    )

    expect(session(<Events.Root>{detail}</Events.Root>)).toBe('<div></div>')

    expect(
      session(
        <Events.Root>
          <Picked index={0}>{detail}</Picked>
        </Events.Root>,
      ),
    ).toMatch(/^<div><div data-family="runtime" data-selected=""><span title="([^"]+)">\1</)
  })

  test('shows events that are of no session, with the time of day', () => {
    const html = page(() => (
      <Events.Root events={log} render={<section />} labelFor={() => 'Someone'}>
        <Events.Count />
        <Picked index={1}>
          <EveryRow>
            {(event) => (
              <Events.Row event={event} render={<Events.Item />} title={undefined}>
                <Events.Time /> <Events.Agent />
              </Events.Row>
            )}
          </EveryRow>
        </Picked>
      </Events.Root>
    ))

    expect(html).toStartWith('<section><span>3</span>')
    expect(html).toContain('<span>10:00:01</span> <span>Someone</span>')

    // Two sessions each have an event of this number. Only one of them was picked.
    expect(html.match(/data-selected/g)).toHaveLength(1)
  })

  test('its hooks have the same for a part of the host’s own', () => {
    const html = page(() => (
      <Events.Root events={log.slice(0, 1)} startedAt={log[0]?.ts}>
        <Hidden />
        <EveryRow>
          {(event) => (
            <Events.Row event={event}>
              <Facts />
            </Events.Row>
          )}
        </EveryRow>
      </Events.Root>
    ))

    // Effects, and text as it is written.
    expect(html).toContain('<i>2</i>')
    expect(html).toContain('<b>agent 0 false</b>')
  })
})

describe('listEvents', () => {
  const everything = { families: new Set(eventFamilies), deltas: true, query: '' }
  const delta = logged('run_a', 3, { type: 'agent.turn.text_delta', ephemeral: true })
  const other = logged('run_a', 4, { threadId: 'thr_2' })
  const all = [...log, delta, other]

  test('leaves out families, text as it is written, and other agents', () => {
    expect(listEvents(all, everything)).toEqual(all)
    expect(listEvents(all, { ...everything, deltas: false })).toEqual([...log, other])
    expect(listEvents(all, { ...everything, threadId: 'thr_2' })).toEqual([other])
    expect(listEvents(all, { ...everything, families: new Set(['runtime']) })).toEqual([])
  })

  test('finds an event by what it says, and by the words a host adds', () => {
    expect(listEvents(all, { ...everything, query: ' WORDS 2 ' })).toEqual(log.slice(2))
    expect(listEvents(all, { ...everything, query: 'garden' })).toEqual([])

    expect(
      listEvents(all, {
        ...everything,
        query: 'garden',
        searchText: ({ runId }) => (runId === 'run_b' ? 'The Garden' : ''),
      }),
    ).toEqual(log.slice(1))
  })
})

const shuttleRows = (columns?: EventRowColumns) =>
  page(() => (
    <Events.Root events={log}>
      <Picked index={0}>
        <EveryRow>
          {(event) => (
            <Shuttle.EventRow event={event} runId={event.runId} runLabel="Mine" columns={columns} />
          )}
        </EveryRow>
      </Picked>
    </Events.Root>
  ))

describe('Shuttle.Events', () => {
  test('has the count, the filter and whose events they are', () => {
    const html = session(<Shuttle.Events onClose={() => {}} />, { focusThread: ENGINEER })

    expect(html).toStartWith('<div class="event-stream flex h-full min-h-0 flex-col">')

    for (const name of [
      'Search events',
      'Filter event families',
      'Follow newest events',
      'Close Event history',
      'Show all threads',
    ]) {
      expect(html).toContain(`aria-label="${name}"`)
    }

    expect(html).toContain('2/6')
  })

  test('its row has the columns it is given, and lights when it is picked', () => {
    const all = shuttleRows()

    expect(all).toContain('10:00:01')
    expect(all).toContain('>Mine</a>')
    expect(all.match(/ bg-accent"/g)).toHaveLength(1)
    expect(all.match(/ hover:bg-accent\/40"/g)).toHaveLength(2)

    const few = shuttleRows({ seq: false, time: false, session: false, detail: false })

    expect(few).not.toContain('10:00:01')
    expect(few).not.toContain('Mine')
    expect(few).not.toContain('tabular-nums')
  })

  test('its details show what the picked event carries', () => {
    const html = page(() => (
      <Events.Root events={log}>
        <Picked index={2}>
          <Shuttle.EventDetail className="mine" />
        </Picked>
      </Events.Root>
    ))

    expect(html).toContain('border-t mine"')
    expect(html).toContain('>agent.message</span>')
    expect(html).toContain('Words 2')
    expect(html).toContain('Envelope')
  })
})
