import { describe, expect, test } from 'bun:test'

import { askUserGate } from '@shuttle/api'
import type {
  SessionEvent as TypedSessionEvent,
  SessionEventOf,
} from '@shuttle/core/session-events'
import type { JsonValue } from '@swirls/looms/core'

import { sessionEvent, threadStarted } from '../../testing/session-event'
import type { SessionEvent } from '../events/event-catalog'
import {
  callProgress,
  canWithdraw,
  sessionFeed,
  streamingTurns,
  type InterjectionKind,
} from './session-feed'

let seq = 0

function event<TType extends TypedSessionEvent['type']>(
  type: TType,
  payload: SessionEventOf<TType>['payload'],
  threadId: string | null = 'thr_root',
): SessionEvent {
  seq += 1

  return sessionEvent(type, payload, { seq, threadId })
}

function started(input: JsonValue, threadId = 'thr_root') {
  seq += 1

  return threadStarted(input, { seq, threadId })
}

function fold(events: readonly SessionEvent[]) {
  return events.reduce((state, next) => sessionFeed.reduce(state, next), sessionFeed.initialState)
}

/** The feed in reading order: message ids for people, text for agents, kinds for the rest. */
function order(feed: ReturnType<typeof fold>) {
  return feed.items.map((item) =>
    item.kind === 'user' ? item.messageId : item.kind === 'agent' ? item.text : item.kind,
  )
}

function shareCall(id: string) {
  return { turn: 1, toolCall: { id, name: 'share_file', arguments: {} } }
}

const readCall = (id: string, turn: number) => ({
  turn,
  toolCall: { id, name: 'read_file', arguments: {} },
})

describe('session feed', () => {
  test('says when a stopped command may still be running', () => {
    const feed = fold([
      event('shuttle.command.left_running', {
        command: 'bun run dev\n--port 3000',
        reason: 'the sandbox did not answer in 10 seconds',
      }),
    ])

    expect(feed.items).toMatchObject([
      {
        kind: 'notice',
        tone: 'error',
        text: 'A command may still be running in the sandbox, because it could not be stopped (the sandbox did not answer in 10 seconds): bun run dev …',
      },
    ])
  })

  test('says once that work could not be saved, until it is', () => {
    const failed = (seqAt: number) =>
      event('shuttle.work.save_failed', { seq: seqAt, error: 'the store is down' })

    const lasting = fold([failed(1), failed(2)])

    expect(lasting.items).toMatchObject([
      {
        kind: 'notice',
        tone: 'error',
        text: "Could not save this session's work, so its only copy is in its sandbox: the store is down",
      },
    ])

    const again = fold([
      failed(1),
      event('shuttle.work.saved', { seq: 2, repos: ['web'] }),
      failed(3),
    ])

    expect(again.items).toHaveLength(2)
  })

  test('opens with the goal from the root thread', () => {
    const feed = fold([started({ goal: 'Ship it' })])

    expect(feed.items).toHaveLength(1)
    expect(feed.items[0]).toMatchObject({ kind: 'user', goal: true, text: 'Ship it' })
    expect(feed.goal).toMatchObject({ text: 'Ship it' })
  })

  test('keeps the repositories the session started with', () => {
    const repo = {
      id: 'repo_1',
      dir: 'docs',
      label: 'Docs',
      defaultBranch: 'main',
      private: true,
      origin: { kind: 'store' as const },
      store: { repoName: 'tenant/docs' },
      hostRef: null,
    }

    const feed = fold([
      started({ goal: 'Ship it', repos: [repo] }),
      // A worker's thread starts with its own input, which names no repositories.
      started({ goal: 'Do a part' }, 'thr_worker'),
    ])

    expect(feed.repos).toEqual([repo])
  })

  test('has no repositories when the start names none', () => {
    const none = fold([started({ goal: 'Ship it' })])

    expect(none.repos).toEqual([])
  })

  test('shows initial attachments on the goal and in session media', () => {
    const screenshot = { id: 'ast_a', name: 'bug.png', mediaType: 'image/png', size: 2048 }

    const feed = fold([started({ goal: 'Fix this', attachments: [screenshot] })])

    expect(feed.items[0]).toMatchObject({ kind: 'user', goal: true, attachments: [screenshot] })
    expect(feed.media).toHaveLength(1)
    expect(feed.media[0]).toMatchObject({ asset: screenshot, source: 'upload' })
  })

  test('shows attached files on their message and shared files where the agent shared them', () => {
    const screenshot = { id: 'ast_a', name: 'bug.png', mediaType: 'image/png', size: 2048 }

    const chart = {
      id: 'ast_b',
      name: 'chart.png',
      mediaType: 'image/png',
      size: 4096,
      kind: 'image',
    }

    const demo = {
      id: 'ast_c',
      name: 'demo.mp4',
      mediaType: 'video/mp4',
      size: 9000,
      kind: 'video',
    }

    const feed = fold([
      // A message may be files alone.
      event('shuttle.user.said', {
        messageId: 'm1',
        text: '',
        author: { id: 'ada', name: 'Ada' },
        attachments: [screenshot],
      }),
      event('agent.tool_call.requested', shareCall('tc1'), 'thr_worker'),
      event(
        'agent.tool.result',
        {
          turn: 1,
          toolCallId: 'tc1',
          name: 'share_file',
          result: { ok: true, asset: chart },
          error: null,
        },
        'thr_worker',
      ),
      // A vendor agent's result arrives as JSON text.
      event('shuttle.vendor.tool_started', shareCall('tc2'), 'thr_worker'),
      event(
        'shuttle.vendor.tool_finished',
        { turn: 1, toolCallId: 'tc2', result: JSON.stringify({ ok: true, asset: demo }) },
        'thr_worker',
      ),
      // A share that failed shows nothing.
      event('agent.tool_call.requested', shareCall('tc3'), 'thr_worker'),
      event(
        'agent.tool.result',
        {
          turn: 1,
          toolCallId: 'tc3',
          name: 'share_file',
          result: { ok: false, error: 'missing' },
          error: null,
        },
        'thr_worker',
      ),
    ])

    expect(feed.items[0]).toMatchObject({ kind: 'user', text: '', attachments: [screenshot] })

    const shared = feed.items.filter((item) => item.kind === 'media')

    expect(shared).toHaveLength(1)
    expect(shared[0]?.assets.map((asset) => asset.name)).toEqual(['chart.png', 'demo.mp4'])

    expect(feed.media.map((entry) => [entry.asset.name, entry.source])).toEqual([
      ['bug.png', 'upload'],
      ['chart.png', 'agent'],
      ['demo.mp4', 'agent'],
    ])

    expect(feed.media[0]?.authorName).toBe('Ada')
    expect(feed.media[1]?.threadId).toBe('thr_worker')
  })

  test('a message keeps its author, and the agent records whose subscription it ran on', () => {
    const feed = fold([
      event('shuttle.user.said', {
        messageId: 'm1',
        text: 'Add a footer',
        author: { id: 'bob', name: 'Bob' },
      }),
      event('shuttle.user.said', { messageId: 'm2', text: 'From before sign-in' }),
      event(
        'shuttle.vendor.turn_started',
        { turn: 1, harness: 'claude-code', label: 'Claude Code', billedTo: 'bob' },
        'thr_lead',
      ),
    ])

    const said = feed.items.filter((item) => item.kind === 'user')

    expect(said.map((item) => item.author)).toEqual([{ id: 'bob', name: 'Bob' }, undefined])
    expect(feed.vendorAgents['thr_lead']).toMatchObject({ billedTo: 'bob' })
  })

  test('work keeps the agent that ran it when the session is switched to another', () => {
    const feed = fold([
      event(
        'shuttle.vendor.turn_started',
        { turn: 1, harness: 'codex', label: 'Codex' },
        'thr_lead',
      ),
      event('shuttle.vendor.tool_started', readCall('tc1', 1), 'thr_lead'),
      event('shuttle.turn.thought', { turn: 2, text: 'My turn now' }, 'thr_lead'),
      event('agent.message', { turn: 2, message: { role: 'assistant', content: '' } }, 'thr_lead'),
      event('agent.tool_call.requested', readCall('tc2', 2), 'thr_lead'),
      event(
        'agent.message',
        { turn: 3, message: { role: 'assistant', content: 'Ok' } },
        'thr_lead',
      ),
    ])

    const ranBy = feed.items.map((item) =>
      item.kind === 'tools' || item.kind === 'agent' ? [item.kind, item.ranBy?.label ?? null] : [],
    )

    // The two calls are different agents', so they are not one row.
    expect(ranBy).toEqual([
      ['tools', 'Codex'],
      ['tools', null],
      ['agent', null],
    ])

    expect(feed.vendorAgents).toEqual({ thr_lead: null })
  })

  test('a message a stopped turn was answering is said to be unanswered, once, on that stop', () => {
    const stoppedReply = (threadId: string) =>
      event(
        'agent.reply',
        { turn: 1, status: 'stopped', text: '', answered: ['m1'], replyTo: 'm1' },
        threadId,
      )

    const feed = fold([
      event('shuttle.user.said', { messageId: 'm1', text: 'Also tell me\nthe output of uptime.' }),
      event('agent.turn.stopped', {}, 'thr_lead'),
      event('agent.turn.stopped', {}, 'thr_worker'),
      stoppedReply('thr_lead'),
      // The worker was sent the same message, and says the same of it.
      stoppedReply('thr_worker'),
    ])

    const notices = feed.items.flatMap((item) =>
      item.kind === 'notice' ? [[item.threadId, item.text]] : [],
    )

    expect(notices).toEqual([
      [
        'thr_lead',
        'Stopped before answering “Also tell me the output of uptime.”. It is taken up when the session goes on.',
      ],
      ['thr_worker', 'Stopped'],
    ])
  })

  test('a stopped reply with no stop notice to add to has its own, and one for no message has none', () => {
    const feed = fold([
      event('shuttle.user.said', { messageId: 'm1', text: 'One' }),
      event('shuttle.user.said', { messageId: 'm2', text: 'Two' }),
      event(
        'agent.reply',
        { turn: 1, status: 'stopped', text: '', answered: ['m1', 'm2', 'unknown'] },
        'thr_lead',
      ),
      event('agent.reply', { turn: 2, status: 'stopped', text: '', answered: [] }, 'thr_lead'),
      event('agent.reply', { turn: 3, status: 'answered', text: 'Done', answered: ['m1'] }),
    ])

    expect(feed.items.filter((item) => item.kind === 'notice')).toMatchObject([
      {
        threadId: 'thr_lead',
        text: 'Stopped before answering 2 messages. They are taken up when the session goes on.',
      },
    ])
  })

  test('keeps steers that land before the routed event', () => {
    const feed = fold([
      event('shuttle.user.said', { messageId: 'm1', text: 'Use zod' }),
      event(
        'agent.steered',
        {
          turn: 0,
          messageId: 'm1',
          message: { role: 'user', content: 'Use zod' },
          interrupt: true,
        },
        'thr_worker',
      ),
      event('shuttle.routed', {
        messageId: 'm1',
        kind: 'correction',
        targetThreadId: 'thr_worker',
        summary: 'interrupted thr_worker',
      }),
    ])

    expect(feed.routes.m1?.kind).toBe('correction')
    expect(feed.deliveries.m1).toEqual([{ threadId: 'thr_worker', interrupt: true }])
  })

  test('groups consecutive tool calls per agent and settles results', () => {
    const call = (id: string, name: string) =>
      event(
        'agent.tool_call.requested',
        { turn: 1, toolCall: { id, name, arguments: { path: `/workspace/${id}` } } },
        'thr_worker',
      )

    const feed = fold([
      call('c1', 'read_file'),
      call('c2', 'edit_file'),
      event(
        'agent.tool.result',
        { turn: 1, toolCallId: 'c2', name: 'edit_file', result: null, error: 'no match' },
        'thr_worker',
      ),
    ])

    expect(feed.items).toHaveLength(1)
    const group = feed.items[0]
    expect(group?.kind).toBe('tools')

    if (group?.kind === 'tools') {
      expect(group.calls.map((entry) => entry.status)).toEqual(['running', 'error'])
    }
  })

  test('skips assistant messages that only carry tool calls', () => {
    const feed = fold([
      event(
        'agent.message',
        { turn: 1, message: { role: 'assistant', content: '', toolCalls: [] } },
        'thr_lead',
      ),
    ])

    expect(feed.items).toHaveLength(0)
  })

  test('shows a notice when the lead restarts, under the name its team gives it', () => {
    const feed = fold([
      event('shuttle.agent.spawned', {
        childThreadId: 'thr_lead',
        agent: 'engineer',
        role: 'lead',
        generation: 0,
        reason: 'initial',
      }),
      // Anyone else the session starts is not the lead starting again.
      event('shuttle.agent.spawned', {
        childThreadId: 'thr_helper',
        agent: 'engineer-helper',
        role: 'helper',
        generation: 1,
      }),
      event('shuttle.agent.spawned', {
        childThreadId: 'thr_lead_1',
        agent: 'engineer',
        role: 'lead',
        generation: 1,
        reason: 'failed',
      }),
    ])

    expect(feed.items).toHaveLength(1)

    expect(feed.items[0]).toMatchObject({
      kind: 'notice',
      text: 'Engineer restarted (generation 1) after failed.',
    })
  })

  test('ties whoever answers beside the work to the message it answers', () => {
    const feed = fold([
      event('shuttle.agent.spawned', {
        childThreadId: 'thr_aside',
        agent: 'aside',
        role: 'aside',
        messageId: 'm1',
      }),
    ])

    expect(feed.asides).toEqual({ thr_aside: 'm1' })
    expect(feed.asideFor).toEqual({ m1: 'thr_aside' })
    expect(feed.items).toHaveLength(0)
  })

  test('turns ask_user gates into answerable questions', () => {
    const pending = fold([
      event(
        'agent.tool_call.requested',
        { turn: 1, toolCall: { id: 'c1', name: 'ask_user', arguments: { title: 'Which?' } } },
        'thr_lead',
      ),
      event('approval.requested', { approvalId: 'a1', title: 'Which?', actions: [] }, 'thr_lead'),
    ])

    expect(pending.items).toHaveLength(1)
    expect(pending.items[0]).toMatchObject({ kind: 'question', approvalId: 'a1', title: 'Which?' })
    expect(pending.items[0]).not.toHaveProperty('decision')

    const answered = sessionFeed.reduce(
      pending,
      event('approval.decided', {
        approvalId: 'a1',
        actionId: 'answer',
        outcome: 'approve',
        payload: { answer: 'The first one' },
      }),
    )

    expect(answered.items[0]).toMatchObject({ decision: { answer: 'The first one' } })
  })

  test("reads an ask_user gate's questions, and the answer as what was chosen and written", () => {
    const asks = {
      questions: [
        {
          header: 'Database',
          question: 'Which database?',
          options: [
            { label: 'Redis', description: '' },
            { label: 'Postgres', description: '' },
          ],
          multiSelect: false,
        },
      ],
    }

    const pending = fold([
      event('approval.requested', { approvalId: 'a1', ...askUserGate(asks) }, 'thr_lead'),
    ])

    expect(pending.items[0]).toMatchObject({ kind: 'question', title: 'Which database?', asks })

    const answered = sessionFeed.reduce(
      pending,
      event('approval.decided', {
        approvalId: 'a1',
        actionId: 'answer',
        outcome: 'approve',
        payload: {
          answers: [{ question: 'Which database?', selected: ['Postgres'], other: 'v18' }],
        },
      }),
    )

    expect(answered.items[0]).toMatchObject({ decision: { answer: 'Postgres, v18' } })
  })

  test('links published PRs to the thread that proposed them', () => {
    const feed = fold([
      event(
        'approval.requested',
        { approvalId: 'pr_publish_1', title: 'Publish pull requests? Fix login', actions: [] },
        'thr_coder',
      ),
      event('approval.decided', {
        approvalId: 'pr_publish_1',
        actionId: 'publish',
        outcome: 'approve',
        payload: { title: 'Fix login', body: '', draft: false },
      }),
      event('shuttle.pr.published', {
        approvalId: 'pr_publish_1',
        threadId: 'thr_coder',
        pulls: [
          {
            fullName: 'acme/api',
            number: 7,
            url: 'https://github.com/acme/api/pull/7',
            draft: false,
            outcome: 'opened',
            openedBy: 'octocat',
          },
        ],
      }),
    ])

    const pull = {
      fullName: 'acme/api',
      number: 7,
      url: 'https://github.com/acme/api/pull/7',
      draft: false,
      outcome: 'opened',
      openedBy: 'octocat',
      threadId: 'thr_coder',
    } as const

    expect(feed.publishedPulls).toEqual([pull])

    expect(feed.items[0]).toMatchObject({
      kind: 'question',
      publish: { status: 'published', pulls: [pull] },
    })
  })

  test('keeps the proposed PR fields so the approval card can prefill them', () => {
    const feed = fold([
      event(
        'approval.requested',
        {
          approvalId: 'pr_publish_4',
          title: 'Publish pull requests?',
          actions: [],
          schema: {
            type: 'object',
            properties: {
              title: { type: 'string', default: 'Add sample docs' },
              body: { type: 'string', default: '## Summary' },
              draft: { type: 'boolean', default: true },
            },
          },
        },
        'thr_coder',
      ),
    ])

    expect(feed.items[0]).toMatchObject({
      defaults: { title: 'Add sample docs', body: '## Summary', draft: true },
    })
  })

  test('stamps stack labels on the publish approval card from gate defaults', () => {
    const feed = fold([
      event(
        'approval.requested',
        {
          approvalId: 'pr_publish_5',
          title: 'Publish?',
          actions: [],
          schema: {
            type: 'object',
            properties: {
              parentPullLabel: { type: 'string', default: 'ByteSliceHQ/glue#2' },
              restackLabel: { type: 'string', default: '#3, #4' },
              repo: { type: 'string', default: 'glue' },
              layer: { type: 'number', default: 2 },
            },
          },
        },
        'thr_coder',
      ),
    ])

    expect(feed.items[0]).toMatchObject({
      defaults: {
        parentPullLabel: 'ByteSliceHQ/glue#2',
        restackLabel: '#3, #4',
        repo: 'glue',
        layer: 2,
      },
    })
  })

  test('records whether publishing opened or updated each pull request', () => {
    const feed = fold([
      event('approval.requested', {
        approvalId: 'pr_publish_2',
        title: 'Update acme/api#7?',
        actions: [],
      }),
      event('approval.decided', {
        approvalId: 'pr_publish_2',
        actionId: 'update',
        outcome: 'approve',
        payload: { title: 'Fix login', body: '', draft: true },
      }),
      event('shuttle.pr.published', {
        approvalId: 'pr_publish_2',
        pulls: [
          {
            fullName: 'acme/api',
            number: 7,
            url: 'https://github.com/acme/api/pull/7',
            draft: true,
            outcome: 'updated',
          },
        ],
      }),
    ])

    const card = feed.items.find((item) => item.kind === 'question')

    expect(card?.kind === 'question' ? card.publish : undefined).toMatchObject({
      status: 'published',
      pulls: [{ number: 7, outcome: 'updated' }],
    })
  })

  test('falls back to the approval thread for PRs published before thread links', () => {
    const feed = fold([
      event(
        'approval.requested',
        { approvalId: 'pr_publish_2', title: 'Publish?', actions: [] },
        'thr_coder',
      ),
      event('shuttle.pr.published', {
        approvalId: 'pr_publish_2',
        pulls: [{ fullName: 'acme/web', number: 3, url: 'u', draft: true }],
      }),
    ])

    expect(feed.publishedPulls[0]?.threadId).toBe('thr_coder')
  })

  test('shows publish failures on the approval card', () => {
    const feed = fold([
      event(
        'approval.requested',
        { approvalId: 'pr_publish_3', title: 'Publish?', actions: [] },
        'thr_coder',
      ),
      event('shuttle.pr.publish_failed', {
        approvalId: 'pr_publish_3',
        error: 'Resource not accessible by integration',
      }),
    ])

    expect(feed.items[0]).toMatchObject({
      publish: { status: 'failed', error: 'Resource not accessible by integration' },
    })

    expect(feed.publishedPulls).toEqual([])
  })

  test('records branch-only publishes for store-hosted repositories on the approval card', () => {
    const feed = fold([
      event(
        'approval.requested',
        { approvalId: 'pr_publish_store', title: 'Publish changes?', actions: [] },
        'thr_coder',
      ),
      event('approval.decided', {
        approvalId: 'pr_publish_store',
        actionId: 'approve',
        outcome: 'approve',
      }),
      event('shuttle.pr.published', {
        approvalId: 'pr_publish_store',
        repo: 'repo_123',
        repoLabel: 'granby-cabin',
        stackId: 1,
        pulls: [],
        layers: [
          {
            layer: 1,
            branch: 'changes/t01m8-s1-1',
            parentBranch: 'main',
            review: { kind: 'branch' },
            outcome: 'opened',
            remoteSha: '3b682c983b511588522294f30282e76803871b6f',
            publishedTree: 'tree_1',
          },
        ],
      }),
    ])

    const expectedBranch = {
      label: 'granby-cabin',
      branch: 'changes/t01m8-s1-1',
      parentBranch: 'main',
      remoteSha: '3b682c983b511588522294f30282e76803871b6f',
      outcome: 'opened' as const,
      threadId: 'thr_coder',
      stack: { id: 1, layer: 1 },
    }

    expect(feed.publishedPulls).toEqual([])
    expect(feed.publishedBranches).toEqual([expectedBranch])

    expect(feed.items[0]).toMatchObject({
      publish: {
        status: 'published',
        pulls: [],
        branches: [expectedBranch],
      },
    })
  })
})

const turnStarted = (turn: number) =>
  event('runtime.effect.attempt.started', {
    effectId: `thr_lead:llm_turn_${turn}`,
    attempt: 1,
  })

const steer = (messageId: string, interrupt = false) =>
  event(
    'agent.steered',
    { turn: 0, messageId, message: { role: 'user', content: messageId }, interrupt },
    'thr_lead',
  )

const said = (messageId: string) => event('shuttle.user.said', { messageId, text: messageId })

// A turn is recorded in one go when it ends, after anything sent while it ran.
const turnRecorded = (turn: number, text: string) => [
  event(
    'shuttle.vendor.tool_started',
    { turn, toolCall: { id: `call_${turn}`, name: 'bash', arguments: {} } },
    'thr_lead',
  ),
  event(
    'shuttle.vendor.tool_finished',
    { turn, toolCallId: `call_${turn}`, result: 'ok' },
    'thr_lead',
  ),
  event('agent.message', { turn, message: { role: 'assistant', content: text } }, 'thr_lead'),
  event('agent.turn.settled', { turn }, 'thr_lead'),
]

describe('messages sent while an agent is mid-turn', () => {
  test('wait for the turn, then follow what it did', () => {
    const running = fold([said('m1'), steer('m1'), turnStarted(1), said('m2'), steer('m2')])

    expect(running.queued).toEqual({ m2: 'thr_lead' })

    const settled = [...turnRecorded(1, 'Server is up.')].reduce(
      (state, next) => sessionFeed.reduce(state, next),
      running,
    )

    expect(order(settled)).toEqual(['m1', 'tools', 'Server is up.', 'm2'])
    expect(settled.queued).toEqual({})
    expect(settled.openTurns).toEqual({})
    // The tool card moved up a place, and its result still finds it.
    expect(settled.toolIndex['call_1']).toBe(1)
    expect(settled.items[1]).toMatchObject({ calls: [{ status: 'ok' }] })
  })

  test('a message to an agent between turns stays where it was sent', () => {
    const feed = fold([
      said('m1'),
      steer('m1'),
      turnStarted(1),
      ...turnRecorded(1, 'Done.'),
      said('m2'),
      steer('m2'),
      turnStarted(2),
    ])

    expect(feed.queued).toEqual({})
    expect(order(feed)).toEqual(['m1', 'tools', 'Done.', 'm2'])
  })

  test('an interruption is read at once and does not wait', () => {
    const feed = fold([turnStarted(1), said('m1'), steer('m1', true)])

    expect(feed.queued).toEqual({})
  })

  test('a turn that never finishes lets its messages go when the agent is stopped', () => {
    const feed = fold([
      turnStarted(1),
      said('m1'),
      steer('m1'),
      event('shuttle.user.said', { messageId: 'q1', text: 'are you there?' }),
      event('runtime.thread.cancelled', { threadId: 'thr_lead' }, 'thr_lead'),
    ])

    expect(feed.queued).toEqual({})
    expect(order(feed)).toEqual(['q1', 'm1'])
  })
})

describe('streaming turns', () => {
  test('accumulates thinking and text until the durable message lands', () => {
    const think = (text: string) =>
      event('agent.turn.thinking_delta', { turn: 1, delta: text }, 'thr_aside')

    const delta = (text: string) =>
      event('agent.turn.text_delta', { turn: 1, delta: text }, 'thr_aside')

    const streamed = [think('Hmm'), think('…'), delta('Hel'), delta('lo')].reduce(
      (state, next) => streamingTurns.reduce(state, next),
      streamingTurns.initialState,
    )

    expect(streamed.thr_aside).toMatchObject({
      turn: 1,
      thinking: 'Hmm…',
      text: 'Hello',
    })

    const settled = streamingTurns.reduce(
      streamed,
      event(
        'agent.message',
        { turn: 1, message: { role: 'assistant', content: 'Hello' } },
        'thr_aside',
      ),
    )

    expect(settled).toEqual({})
  })

  test('clears on turn settled', () => {
    const streamed = streamingTurns.reduce(
      streamingTurns.initialState,
      event('agent.turn.text_delta', { turn: 2, delta: 'Hi' }, 'thr_worker'),
    )

    expect(
      streamingTurns.reduce(streamed, event('agent.turn.settled', { turn: 2 }, 'thr_worker')),
    ).toEqual({})
  })
})

describe('thinking fold', () => {
  test('pairs a thought onto the following assistant reply', () => {
    const feed = fold([
      event(
        'shuttle.turn.thought',
        { turn: 1, text: 'I should greet the user', durationMs: 1200 },
        'thr_aside',
      ),
      event(
        'agent.message',
        { turn: 1, message: { role: 'assistant', content: 'Hello there' } },
        'thr_aside',
      ),
    ])

    expect(feed.items).toHaveLength(1)

    expect(feed.items[0]).toMatchObject({
      kind: 'agent',
      text: 'Hello there',
      thought: {
        text: 'I should greet the user',
        durationMs: 1200,
        turn: 1,
      },
    })
  })

  test('folds consecutive silent thoughts and tool calls into one activity card', () => {
    const feed = fold([
      event(
        'shuttle.turn.thought',
        { turn: 1, text: 'Need to inspect the file first', durationMs: 800 },
        'thr_worker',
      ),
      event(
        'agent.message',
        { turn: 1, message: { role: 'assistant', content: '', toolCalls: [] } },
        'thr_worker',
      ),
      event(
        'agent.tool_call.requested',
        { turn: 1, toolCall: { id: 'c1', name: 'read_file', arguments: { path: '/a.ts' } } },
        'thr_worker',
      ),
      event(
        'agent.tool.result',
        { turn: 1, toolCallId: 'c1', name: 'read_file', result: 'ok', error: null },
        'thr_worker',
      ),
      event('agent.turn.settled', { turn: 1 }, 'thr_worker'),
      event(
        'shuttle.turn.thought',
        { turn: 2, text: 'Now patch the import', durationMs: 1100 },
        'thr_worker',
      ),
      event(
        'agent.message',
        { turn: 2, message: { role: 'assistant', content: '', toolCalls: [] } },
        'thr_worker',
      ),
      event(
        'agent.tool_call.requested',
        { turn: 2, toolCall: { id: 'c2', name: 'edit_file', arguments: { path: '/a.ts' } } },
        'thr_worker',
      ),
    ])

    expect(feed.items).toHaveLength(1)
    const item = feed.items[0]
    expect(item?.kind).toBe('tools')

    if (item?.kind === 'tools') {
      expect(item.calls).toHaveLength(2)
      expect(item.thoughts).toHaveLength(2)
      expect(item.steps.map((step) => step.kind)).toEqual(['thought', 'call', 'thought', 'call'])

      expect(item.steps[1]).toMatchObject({
        kind: 'call',
        call: { toolCallId: 'c1', status: 'ok' },
      })
    }
  })

  test('attaches a thought onto an ask_user question card', () => {
    const feed = fold([
      event(
        'shuttle.turn.thought',
        { turn: 3, text: 'Better confirm the port with the user', durationMs: 650 },
        'thr_lead',
      ),
      event(
        'agent.message',
        { turn: 3, message: { role: 'assistant', content: '', toolCalls: [] } },
        'thr_lead',
      ),
      event(
        'agent.tool_call.requested',
        { turn: 3, toolCall: { id: 'q1', name: 'ask_user', arguments: { title: 'Port?' } } },
        'thr_lead',
      ),
      event(
        'approval.requested',
        { approvalId: 'a_port', title: 'Port?', actions: [] },
        'thr_lead',
      ),
    ])

    expect(feed.items).toHaveLength(1)

    expect(feed.items[0]).toMatchObject({
      kind: 'question',
      approvalId: 'a_port',
      thought: {
        text: 'Better confirm the port with the user',
        durationMs: 650,
        turn: 3,
      },
    })
  })

  test('flushes an unclaimed thought when a turn settles with no text or tools', () => {
    const feed = fold([
      event(
        'shuttle.turn.thought',
        { turn: 4, text: 'Nothing left to do', durationMs: 300 },
        'thr_worker',
      ),
      event('agent.turn.settled', { turn: 4 }, 'thr_worker'),
    ])

    expect(feed.items).toHaveLength(1)

    expect(feed.items[0]).toMatchObject({
      kind: 'thought',
      text: 'Nothing left to do',
      durationMs: 300,
      turn: 4,
    })
  })
})

describe('review in the session feed', () => {
  const asked = event(
    'approval.requested',
    {
      approvalId: 'pr_review_1',
      title: 'Submit pull request review?',
      actions: [],
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string', default: 'Two bugs in the storage handler.' },
          verdict: { type: 'string', default: 'request_changes' },
        },
      },
    },
    'thr_reviewer',
  )

  test("the reviewer's summary and verdict are what the form starts from", () => {
    const feed = fold([asked])

    expect(feed.pendingReviewApprovalId).toBe('pr_review_1')

    expect(feed.reviewProposal).toEqual({
      summary: 'Two bugs in the storage handler.',
      verdict: 'request_changes',
    })
  })

  test('a review GitHub refused says so, and one that went through says what was sent', () => {
    const failed = fold([
      asked,
      event('shuttle.review.submit_failed', { approvalId: 'pr_review_1', error: 'GitHub said no' }),
    ])

    expect(failed.reviewOutcome).toEqual({ status: 'failed', error: 'GitHub said no' })

    const sent = fold([
      asked,
      event('shuttle.review.submitted', {
        fullName: 'acme/glue',
        number: 8,
        verdict: 'request_changes',
        commentCount: 3,
        unanchoredCount: 1,
      }),
    ])

    expect(sent.reviewOutcome).toEqual({
      status: 'submitted',
      verdict: 'request_changes',
      commentCount: 3,
      unanchoredCount: 1,
    })
  })
})

function recruit(id: string) {
  return { turn: 1, toolCall: { id, name: 'recruit', arguments: { text: 'Map the routes' } } }
}

/** Each tool call of a thread with how it stands, in the order they were made. */
function statuses(feed: ReturnType<typeof fold>, threadId: string) {
  return feed.items.flatMap((item) =>
    item.kind === 'tools' && item.threadId === threadId
      ? item.calls.map((call) => [call.name, call.status])
      : [],
  )
}

describe('tool calls of a turn that was stopped', () => {
  test('a call still out when its turn is stopped no longer shows as running', () => {
    const feed = fold([
      event('agent.tool_call.requested', recruit('rec_1'), 'thr_lead'),
      event('agent.turn.stopped', {}, 'thr_lead'),
    ])

    expect(statuses(feed, 'thr_lead')).toEqual([['recruit', 'stopped']])

    const stopped = feed.items.find((item) => item.kind === 'tools')

    expect(stopped?.kind === 'tools' ? stopped.steps : []).toMatchObject([
      { kind: 'call', call: { status: 'stopped' } },
    ])
  })

  test('a call still out when its thread is cancelled is closed, and other threads are left alone', () => {
    const feed = fold([
      event('agent.tool_call.requested', recruit('rec_1'), 'thr_lead'),
      event('agent.tool_call.requested', shareCall('share_1'), 'thr_helper'),
      event('runtime.thread.cancelled', { threadId: 'thr_helper' }, 'thr_helper'),
    ])

    expect(statuses(feed, 'thr_helper')).toEqual([['share_file', 'stopped']])
    expect(statuses(feed, 'thr_lead')).toEqual([['recruit', 'running']])
  })

  test('a call that finished before the stop keeps its result, and a late result still lands', () => {
    const feed = fold([
      event('agent.tool_call.requested', recruit('rec_1'), 'thr_lead'),
      event(
        'agent.tool.result',
        { turn: 1, toolCallId: 'rec_1', name: 'recruit', result: 'mapped', error: null },
        'thr_lead',
      ),
      event('agent.tool_call.requested', recruit('rec_2'), 'thr_lead'),
      event('agent.turn.stopped', {}, 'thr_lead'),
    ])

    expect(statuses(feed, 'thr_lead')).toEqual([
      ['recruit', 'ok'],
      ['recruit', 'stopped'],
    ])

    const late = fold([
      event('agent.tool_call.requested', recruit('rec_3'), 'thr_lead'),
      event('agent.turn.stopped', {}, 'thr_lead'),
      event(
        'agent.tool.result',
        { turn: 1, toolCallId: 'rec_3', name: 'recruit', result: null, error: 'cancelled' },
        'thr_lead',
      ),
    ])

    expect(statuses(late, 'thr_lead')).toEqual([['recruit', 'error']])
  })

  test('a turn that settles by itself leaves a call that is still out as it is', () => {
    const feed = fold([
      event('agent.tool_call.requested', recruit('rec_1'), 'thr_lead'),
      event('agent.turn.settled', { turn: 1 }, 'thr_lead'),
    ])

    expect(statuses(feed, 'thr_lead')).toEqual([['recruit', 'running']])
  })
})

/** The one call of a thread, as the feed holds it. */
function onlyCall(feed: ReturnType<typeof fold>, threadId: string) {
  const [call] = feed.items.flatMap((item) =>
    item.kind === 'tools' && item.threadId === threadId ? item.calls : [],
  )

  if (call === undefined) {
    throw new Error('expected a call')
  }

  return call
}

const STARTED = { status: 'started' as const, thread: 'thr_helper', report: 'It reports later.' }

/** A lead recruits a helper: the session starts it and the call is answered at once. */
function recruited() {
  return [
    event('agent.tool_call.requested', recruit('rec_1'), 'thr_lead'),
    event('shuttle.helper.requested', {
      toolCallId: 'rec_1',
      recruiter: 'thr_lead',
      agent: 'engineer-helper',
      task: 'Map the routes',
      input: { text: 'Map the routes' },
    }),
    event('shuttle.agent.spawned', {
      childThreadId: 'thr_helper',
      agent: 'engineer-helper',
      role: 'helper',
      toolCallId: 'rec_1',
      recruiter: 'thr_lead',
      output: STARTED,
    }),
    event(
      'agent.tool.result',
      { turn: 1, toolCallId: 'rec_1', name: 'recruit', result: STARTED, error: null },
      'thr_lead',
    ),
  ]
}

function reported(status: 'completed' | 'failed' | 'stopped') {
  return event('shuttle.helper.reported', {
    childThreadId: 'thr_helper',
    recruiter: 'thr_lead',
    agent: 'engineer-helper',
    toolCallId: 'rec_1',
    status,
    messageId: 'helper_report_thr_helper',
  })
}

function reportSteer(content: string) {
  return event(
    'agent.steered',
    {
      turn: 0,
      interrupt: false,
      messageId: 'helper_report_thr_helper',
      message: { role: 'user', content },
    },
    'thr_lead',
  )
}

describe('a call that recruits', () => {
  test('shows its helper at work once it is answered, not as done', () => {
    const feed = fold(recruited())
    const call = onlyCall(feed, 'thr_lead')

    // The call itself was answered, and the helper it started has not finished.
    expect(call.status).toBe('ok')

    expect(call.helper).toEqual({
      threadId: 'thr_helper',
      agent: 'engineer-helper',
      state: 'working',
    })

    expect(callProgress(call)).toBe('running')

    expect(feed.recruiters).toEqual({ thr_helper: 'thr_lead' })
  })

  test('is still at work after its recruiter’s turn has ended', () => {
    const feed = fold([
      ...recruited(),
      event('agent.turn.settled', { turn: 1 }, 'thr_lead'),
      event('agent.reply', { turn: 1, status: 'answered', text: '', answered: [] }, 'thr_lead'),
    ])

    expect(callProgress(onlyCall(feed, 'thr_lead'))).toBe('running')
  })

  test('goes by how its helper ended', () => {
    const helper = 'thr_helper'

    const ends = [
      [
        () => event('runtime.thread.completed', { threadId: helper, output: null }, helper),
        'finished',
        'ok',
      ],
      [
        () => event('runtime.thread.failed', { threadId: helper, error: 'It broke' }, helper),
        'failed',
        'error',
      ],
      [
        () => event('runtime.thread.cancelled', { threadId: helper }, helper),
        'cancelled',
        'stopped',
      ],
    ] as const

    for (const [ended, state, progress] of ends) {
      const feed = fold([...recruited(), ended()])
      const call = onlyCall(feed, 'thr_lead')

      expect(call.helper).toMatchObject({ state })
      expect(callProgress(call)).toBe(progress)
      // What the call was answered with is kept.
      expect(call.result).toEqual(STARTED)
    }
  })

  test('shows as failed, with the reason, when the session refused it', () => {
    const error =
      '8 agents you started are still working, which is the most a session runs at once.'

    const refused = fold([
      event('agent.tool_call.requested', recruit('rec_1'), 'thr_lead'),
      event('shuttle.helper.refused', {
        toolCallId: 'rec_1',
        recruiter: 'thr_lead',
        agent: 'engineer-helper',
        error,
      }),
    ])

    expect(onlyCall(refused, 'thr_lead')).toMatchObject({ status: 'error', error })
    expect(onlyCall(refused, 'thr_lead').helper).toBeUndefined()
    expect(callProgress(onlyCall(refused, 'thr_lead'))).toBe('error')

    // The call's own result says the same.
    const answered = fold([
      event('agent.tool_call.requested', recruit('rec_1'), 'thr_lead'),
      event(
        'agent.tool.result',
        { turn: 1, toolCallId: 'rec_1', name: 'recruit', result: null, error },
        'thr_lead',
      ),
    ])

    expect(onlyCall(answered, 'thr_lead')).toMatchObject({ status: 'error', error })
  })
})

describe('a report from a helper', () => {
  test('is a row of its own, from the helper, with what it was asked and what it found', () => {
    const feed = fold([
      event('shuttle.user.said', { messageId: 'm1', text: 'Map the app' }),
      ...recruited(),
      event('runtime.thread.completed', { threadId: 'thr_helper', output: null }, 'thr_helper'),
      reportSteer(
        '[Report from Engineer helper: finished]\nIts task: Map the routes\n\nThere are **seven** routes.\n\nAll under /app.',
      ),
      reported('completed'),
    ])

    const report = feed.items.at(-1)

    expect(report).toMatchObject({
      kind: 'report',
      threadId: 'thr_lead',
      helperThreadId: 'thr_helper',
      agent: 'engineer-helper',
      toolCallId: 'rec_1',
      status: 'completed',
      task: 'Map the routes',
      text: 'There are **seven** routes.\n\nAll under /app.',
    })

    // It is not a message from a person, and is not shown as one sent to the lead.
    expect(feed.items.filter((item) => item.kind === 'user')).toHaveLength(1)
    expect(feed.deliveries.helper_report_thr_helper).toBeUndefined()
    expect(feed.queued.helper_report_thr_helper).toBeUndefined()
    expect(feed.unclaimedSteers).toEqual({})
  })

  test('says when the helper failed or was stopped', () => {
    const failed = fold([
      ...recruited(),
      reportSteer('[Report from Engineer helper: failed]\n\nIt ran out of turns.'),
      reported('failed'),
    ])

    expect(failed.items.at(-1)).toMatchObject({
      kind: 'report',
      status: 'failed',
      text: 'It ran out of turns.',
    })

    expect(failed.items.at(-1)).not.toHaveProperty('task', expect.anything())

    const stopped = fold([
      ...recruited(),
      reportSteer(
        '[Report from Engineer helper: stopped by a person before it finished]\n\nDo not start it again unless someone asks.',
      ),
      reported('stopped'),
    ])

    expect(stopped.items.at(-1)).toMatchObject({ kind: 'report', status: 'stopped' })
  })

  test('leaves a message a person sent to an agent as it was', () => {
    const feed = fold([
      event('shuttle.user.said', { messageId: 'm1', text: 'only unit tests' }),
      event(
        'agent.steered',
        { turn: 0, interrupt: false, messageId: 'm1', message: { role: 'user', content: 'x' } },
        'thr_lead',
      ),
    ])

    expect(feed.deliveries.m1).toEqual([{ threadId: 'thr_lead', interrupt: false }])
    expect(feed.unclaimedSteers).toEqual({})
  })
})

const sent = (messageId: string, forceKind?: InterjectionKind) =>
  event(
    'shuttle.user.said',
    forceKind === undefined
      ? { messageId, text: 'Use zod' }
      : { messageId, text: 'Use zod', forceKind },
  )

const steered = (messageId: string) =>
  event('shuttle.routed', {
    messageId,
    kind: 'task',
    targetThreadId: null,
    summary: 'steered engineer',
    queued: false,
    lead: true,
    steeredThreadId: 'thr_lead',
  })

function message(feed: ReturnType<typeof fold>, messageId: string) {
  const item = feed.items.find((entry) => entry.kind === 'user' && entry.messageId === messageId)

  if (item?.kind !== 'user') {
    throw new Error(`no message ${messageId}`)
  }

  return item
}

describe('a message the reader can take back', () => {
  test('can be until an agent is asked to read it', () => {
    const waiting = fold([sent('m1'), steered('m1')])

    expect(canWithdraw(waiting, message(waiting, 'm1'))).toBe(true)

    const read = fold([
      sent('m1'),
      steered('m1'),
      event('agent.steer.sent', { turn: 2, messageIds: ['m1'] }, 'thr_lead'),
    ])

    expect(canWithdraw(read, message(read, 'm1'))).toBe(false)
  })

  test('cannot be once a vendor agent took it while it worked', () => {
    const read = fold([
      sent('m1'),
      steered('m1'),
      event('shuttle.steer.delivered', { messageId: 'm1' }),
    ])

    expect(canWithdraw(read, message(read, 'm1'))).toBe(false)
  })

  test('cannot be once it interrupts, or when it was asked beside the work', () => {
    const feed = fold([sent('m1', 'correction'), sent('m2', 'question')])

    expect(canWithdraw(feed, message(feed, 'm1'))).toBe(false)
    expect(canWithdraw(feed, message(feed, 'm2'))).toBe(false)
  })

  test('cannot be once it went to every agent at once', () => {
    const feed = fold([
      sent('m1'),
      event('shuttle.routed', {
        messageId: 'm1',
        kind: 'constraint',
        targetThreadId: null,
        summary: 'constraint to 2 agents',
        queued: false,
      }),
    ])

    expect(canWithdraw(feed, message(feed, 'm1'))).toBe(false)
  })

  test('held for the next lead, is read once a lead starts', () => {
    const held = fold([
      sent('m1'),
      event('shuttle.routed', {
        messageId: 'm1',
        kind: 'task',
        targetThreadId: null,
        summary: 'held for the lead',
        queued: true,
      }),
    ])

    expect(canWithdraw(held, message(held, 'm1'))).toBe(true)

    const leading = sessionFeed.reduce(
      held,
      event('shuttle.agent.spawned', {
        childThreadId: 'thr_lead',
        agent: 'engineer',
        role: 'lead',
        generation: 0,
        reason: 'initial',
      }),
    )

    expect(canWithdraw(leading, message(leading, 'm1'))).toBe(false)
  })

  test('leaves the feed once taken back, from the session or from its agent', () => {
    const fromSession = fold([
      sent('m1'),
      sent('m2'),
      event('shuttle.message.withdraw.handled', { messageId: 'm1', outcome: 'withdrawn' }),
    ])

    expect(order(fromSession).slice(-1)).toEqual(['m2'])
    expect(fromSession.messageText.m1).toBeUndefined()

    const fromAgent = fold([
      sent('m1'),
      steered('m1'),
      event('agent.steer.withdrawn', { messageId: 'm1' }, 'thr_lead'),
    ])

    expect(order(fromAgent)).not.toContain('m1')
    expect(fromAgent.routes.m1).toBeUndefined()
  })

  test('stays, read, when taking it back was refused', () => {
    const feed = fold([
      sent('m1'),
      steered('m1'),
      event('agent.steer.withdraw_refused', { messageId: 'm1', reason: 'sent' }, 'thr_lead'),
    ])

    expect(order(feed)).toContain('m1')
    expect(canWithdraw(feed, message(feed, 'm1'))).toBe(false)
  })
})

describe('an interrupting message', () => {
  test('stops the calls the turn it interrupts had out', () => {
    const feed = fold([
      sent('m1'),
      event(
        'agent.tool_call.requested',
        { turn: 1, toolCall: { id: 'call_1', name: 'bash', arguments: { command: 'sleep 45' } } },
        'thr_lead',
      ),
      event(
        'agent.steered',
        {
          turn: 1,
          messageId: 'm1',
          message: { role: 'user', content: 'Skip it' },
          interrupt: true,
        },
        'thr_lead',
      ),
    ])

    const tools = feed.items.find((item) => item.kind === 'tools')

    expect(tools?.kind === 'tools' ? tools.calls.map((call) => call.status) : []).toEqual([
      'stopped',
    ])
  })
})
