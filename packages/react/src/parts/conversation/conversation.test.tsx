import { expect, test } from 'bun:test'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Suspense, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { sessionQueries } from '../../features/sessions/session-queries'
import {
  Conversation,
  createShuttleHost,
  Message,
  Shuttle,
  useMessage,
  type ConversationRowProps,
  type ConversationRows,
} from '../../index'
import { sessionReplayAnswers } from '../../replay/answers'
import { createSessionReplay, type ReplayEvent } from '../../replay/session-replay'
import { capabilitiesQuery } from '../../shuttle'
import { TooltipProvider } from '../../ui'
import { useRowList } from './context'
import { AtWork, Row } from './list'
import { speaksFirst, type AgentMessage } from './rows'

const baseUrl = 'https://shuttle.example'
const LEAD = 'thr_lead'
const ASIDE = 'thr_aside'

type EventBody = Omit<ReplayEvent, 'at'>

function thread(threadId: string, definitionName: string, parentThreadId: string | null) {
  return {
    type: 'runtime.thread.started',
    threadId,
    parentThreadId: parentThreadId ?? undefined,
    payload: {
      threadId,
      kind: 'agent',
      definitionName,
      definitionVersion: 'v1',
      input: {},
      parentThreadId,
    },
  } satisfies EventBody
}

function said(messageId: string, text: string) {
  return {
    type: 'shuttle.user.said',
    threadId: 'thr_root',
    payload: { messageId, text, author: { id: 'user_1', name: 'Ada' } },
  } satisfies EventBody
}

const EVENTS: readonly EventBody[] = [
  thread('thr_root', 'session', null),
  thread(LEAD, 'lead', 'thr_root'),
  said('msg_1', 'Why does the build fail?'),
  {
    type: 'shuttle.routed',
    threadId: 'thr_root',
    payload: {
      messageId: 'msg_1',
      kind: 'task',
      summary: 'for the lead',
      targetThreadId: LEAD,
      queued: false,
    },
  },
  {
    type: 'agent.steered',
    threadId: LEAD,
    payload: {
      messageId: 'msg_1',
      message: { role: 'user', content: 'Why does the build fail?' },
      interrupt: false,
    },
  },
  {
    type: 'shuttle.turn.thought',
    threadId: LEAD,
    payload: { text: 'Look at the log first.', durationMs: 4_000, turn: 1 },
  },
  {
    type: 'agent.message',
    threadId: LEAD,
    payload: { message: { role: 'assistant', content: 'A **missing** file.' }, turn: 1 },
  },
  {
    type: 'agent.tool_call.requested',
    threadId: LEAD,
    payload: {
      turn: 2,
      toolCall: { id: 'call_1', name: 'read_file', arguments: { path: 'src/a.ts' } },
    },
  },
  {
    type: 'agent.tool.result',
    threadId: LEAD,
    payload: { turn: 2, toolCallId: 'call_1', name: 'read_file', result: {}, error: null },
  },
  said('msg_2', 'And the tests?'),
]

let drawn = 0

/** A session replayed to its end, drawn once with `children` as its page. */
async function draw(children: ReactNode, events = EVENTS): Promise<string> {
  drawn += 1

  // A run's store is kept by its id, so each drawing is of a session of its own.
  const runId = `o-org_1-session_parts_${drawn}`

  const replay = createSessionReplay({
    baseUrl,
    runId,
    events: events.map((event, index) => ({ ...event, at: index * 100 })),
    from: events.length * 100,
    speed: 0,
    answer: (request) =>
      request.path === '/capabilities'
        ? { modules: ['session'], previews: true, grants: false }
        : sessionReplayAnswers(request),
  })

  const host = createShuttleHost({ baseUrl, fetch: replay.fetch, runStore: replay.runStore })
  const queryClient = new QueryClient()

  await queryClient.query(sessionQueries(host, runId).harness)
  await queryClient.query(sessionQueries(host, runId).agents)
  await queryClient.query(capabilitiesQuery(host))
  await host.whenRunSynced(runId, 'user_1')

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Shuttle.Provider
        host={host}
        router={{
          Link: ({ to, ...props }) => <a {...props} data-page={to.page} />,
          navigate: () => {},
          location: null,
        }}
        identity={{
          tenant: {
            user: { id: 'user_1', name: 'Ada', email: '' },
            org: { id: 'org_1', role: 'member' },
            runs: { workspace: 'w', personal: 'p', pulls: null, playbook: 'b' },
          },
          listPeople: () => Promise.resolve([]),
        }}
      >
        <TooltipProvider>
          <Suspense fallback="Reading">
            <Shuttle.Session id={runId} onThreadChange={() => {}}>
              <Conversation.Root>{children}</Conversation.Root>
            </Shuttle.Session>
          </Suspense>
        </TooltipProvider>
      </Shuttle.Provider>
    </QueryClientProvider>,
  )
}

/** The rows without the scroller, which draws none where nothing has a height. */
function EveryRow({ rows }: { rows: ConversationRows }) {
  return useRowList().rows.map((row) => (
    <Row
      key={row.id}
      row={row}
      first
      rows={rows}
      enters={false}
      enteringClassName={undefined}
      onSettled={() => {}}
    />
  ))
}

/** A message with every part there is, and nothing else. */
function BareMessage({ item }: ConversationRowProps<'user'> | ConversationRowProps<'agent'>) {
  return (
    <Message.Root item={item}>
      <Message.Author />
      <Message.Time />
      <Message.Copy />
      <Message.Thinking>{(thinking) => <p>thought {thinking.durationMs}</p>}</Message.Thinking>
      <Message.Text />
      <Message.Attachments>{({ asset }) => asset.name}</Message.Attachments>
      <Message.Links>{({ address }) => address}</Message.Links>
      <Message.Unread>
        <Message.Edit />
        <Message.Withdraw />
      </Message.Unread>
      <Message.Recipients>
        {({ label, state }) => (
          <i>
            {label} {state}
          </i>
        )}
      </Message.Recipients>
      <Message.Replies row={BareMessage} />
    </Message.Root>
  )
}

const Nothing = () => null

const BARE: ConversationRows = {
  user: BareMessage,
  agent: BareMessage,
  thought: Nothing,
  tools: Nothing,
  question: Nothing,
  report: Nothing,
  media: Nothing,
  notice: Nothing,
  delegation: Nothing,
}

test('the parts of a message carry no class and no style', async () => {
  const html = await draw(<EveryRow rows={BARE} />)

  expect(html).not.toContain('class=')
  expect(html).not.toContain('style=')
})

test('the parts say what a message is, on the element and in it', async () => {
  const html = await draw(<EveryRow rows={BARE} />)

  expect(html).toContain('<div data-from="person" data-own="" data-unread="">')
  expect(html).toContain('<div data-from="agent">')
  expect(html).toContain('<p>thought 4000</p>')
  expect(html).toContain('<strong data-markdown="strong">missing</strong>')
  // Only the message no agent has been given can be taken back.
  expect(html.split('>Withdraw</button>')).toHaveLength(2)
})

test('a page an agent says is running is offered as a link', async () => {
  const html = await draw(<EveryRow rows={BARE} />, [
    ...EVENTS,
    {
      type: 'agent.message',
      threadId: LEAD,
      payload: {
        message: { role: 'assistant', content: 'Running on http://localhost:5173/' },
        turn: 3,
      },
    },
  ])

  expect(html).toContain('<div>5173</div></div>')
})

test('an answer given beside the work is drawn under its question', async () => {
  const html = await draw(<EveryRow rows={BARE} />, [
    ...EVENTS,
    {
      type: 'shuttle.agent.spawned',
      threadId: 'thr_root',
      payload: { childThreadId: ASIDE, agent: 'aside', role: 'aside', messageId: 'msg_2' },
    },
    thread(ASIDE, 'aside', 'thr_root'),
    {
      type: 'agent.message',
      threadId: ASIDE,
      payload: { message: { role: 'assistant', content: 'They pass.' }, turn: 1 },
    },
  ])

  const question = html.indexOf('And the tests?')

  expect(question).toBeGreaterThan(-1)
  expect(html.indexOf('They pass.')).toBeGreaterThan(question)
  expect(html).toEndWith('</div></div></div>')
})

function Mine() {
  return <>Mine: {useMessage().item.text}</>
}

function MyMessage({ item }: ConversationRowProps<'user'>) {
  return (
    <Message.Root item={item} render={<blockquote />}>
      <Mine />
    </Message.Root>
  )
}

test('a host draws one kind of row its own way and keeps the rest', async () => {
  const shuttle = await draw(<EveryRow rows={Shuttle.rows} />)
  const mixed = await draw(<EveryRow rows={{ ...Shuttle.rows, user: MyMessage }} />)

  expect(mixed).toContain('Mine: Why does the build fail?</blockquote>')
  expect(mixed).not.toContain('group/user')
  expect(shuttle).toContain('group/user')

  // The tools an agent used are Shuttle's in both.
  for (const html of [shuttle, mixed]) {
    expect(html).toContain('read 1 file')
  }
})

const Busy = ({ threadId }: { threadId: string | null }) => <p>at work: {threadId}</p>

function Silence() {
  const last = useRowList().rows.at(-1)

  return last === undefined ? null : <AtWork last={last} working={Busy} />
}

test('a silence is filled only while the agent works and no row says so', async () => {
  const lead = {
    type: 'shuttle.agent.spawned',
    threadId: 'thr_root',
    payload: { childThreadId: LEAD, agent: 'lead', role: 'lead' },
  } satisfies EventBody

  const events = [lead, ...EVENTS.slice(0, -1)]

  const started = {
    type: 'agent.turn.started',
    threadId: LEAD,
    payload: { turn: 3 },
  } satisfies EventBody

  const running = {
    type: 'agent.tool_call.requested',
    threadId: LEAD,
    payload: {
      turn: 3,
      toolCall: { id: 'call_2', name: 'read_file', arguments: { path: 'src/b.ts' } },
    },
  } satisfies EventBody

  const settled = {
    type: 'agent.turn.settled',
    threadId: LEAD,
    payload: { turn: 3 },
  } satisfies EventBody

  expect(await draw(<Silence />, [...events, started])).toContain(`at work: ${LEAD}`)
  expect(await draw(<Silence />, [...events, started, running])).toBe('')
  expect(await draw(<Silence />, [...events, started, settled])).toBe('')
})

const byCodex = (turn: number) =>
  ({
    type: 'shuttle.vendor.turn_started',
    threadId: LEAD,
    payload: { turn, harness: 'codex', label: 'Codex', billedTo: 'user_1' },
  }) satisfies EventBody

const reply = (turn: number, content: string) =>
  ({
    type: 'agent.message',
    threadId: LEAD,
    payload: { message: { role: 'assistant', content }, turn },
  }) satisfies EventBody

const Authors = () =>
  useRowList().rows.map((row) =>
    row.kind === 'agent' || row.kind === 'writing' ? (
      <Message.Root key={row.id} item={row}>
        <Message.Author /> said <Message.Text />
      </Message.Root>
    ) : null,
  )

test('each reply goes by the agent that wrote it when the session is switched to another', async () => {
  const threads = EVENTS.slice(0, 2)

  const html = await draw(<Authors />, [
    ...threads,
    byCodex(1),
    reply(1, 'From Codex.'),
    // Switched to Shuttle's own agent, which says nothing of itself when it starts.
    reply(2, 'From Shuttle.'),
    byCodex(3),
    reply(3, 'From Codex again.'),
  ])

  const words = html.replaceAll(/<[^>]*>/g, '').replaceAll(/\s+/g, ' ')

  const alone = (await draw(<Authors />, [...threads, reply(1, 'Alone.')]))
    .replaceAll(/<[^>]*>/g, '')
    .split(' said')[0]

  expect(alone).not.toBe('Codex')

  expect(words.trim()).toBe(
    `Codex said From Codex. ${alone} said From Shuttle. Codex said From Codex again.`,
  )
})

const saidBy = (id: string, ranBy: AgentMessage['ranBy']): AgentMessage => ({
  kind: 'agent',
  id,
  seq: 1,
  ts: 1,
  threadId: LEAD,
  text: id,
  ranBy,
})

test('a row says whose it is where the thread goes on under another agent', () => {
  const codex = { turn: 1, harness: 'codex', label: 'Codex' }

  expect(speaksFirst(saidBy('b', codex), saidBy('a', { ...codex, turn: 2 }))).toBe(false)
  expect(speaksFirst(saidBy('b', null), saidBy('a', codex))).toBe(true)
  expect(speaksFirst(saidBy('b', undefined), saidBy('a', codex))).toBe(false)
  expect(speaksFirst(saidBy('b', null), undefined)).toBe(true)
})

test('a part outside a conversation says where it belongs', () => {
  expect(() => renderToStaticMarkup(<Message.Text />)).toThrow('<Message.Root>')
})
