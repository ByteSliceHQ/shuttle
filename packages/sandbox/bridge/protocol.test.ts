import { describe, expect, test } from 'bun:test'

import type { JsonValue } from './json.ts'
import {
  BRIDGE_MAX_TOOL_OUTPUT,
  clipToolOutput,
  decodeAskAnswer,
  decodePlan,
  decodePlanAnswer,
  decodePreview,
  decodePreviewTarget,
  decodeQuestions,
  decodeSteer,
  decodeTurnRequest,
  parseBridgeEvents,
  readPlanItems,
  type BridgeEventBody,
  type BridgePlanItem,
} from './protocol.ts'

const encode = (text: string) => new TextEncoder().encode(text)

describe('parseBridgeEvents', () => {
  test('returns whole events and leaves a partial line for the next read', () => {
    const first = '{"type":"text_delta","delta":"hé","seq":1,"at":1}\n'
    const chunk = encode(`${first}{"type":"text_del`)
    const parsed = parseBridgeEvents(chunk)

    expect(parsed.events).toEqual([{ type: 'text_delta', delta: 'hé', seq: 1, at: 1 }])
    expect(parsed.consumed).toBe(encode(first).length)
  })

  test('passes over an event of a kind it does not know and still reads the rest', () => {
    const known = '{"type":"text_delta","delta":"a","seq":2,"at":2}\n'
    const chunk = encode(`{"type":"from_a_newer_bridge","seq":1,"at":1}\n${known}`)
    const parsed = parseBridgeEvents(chunk)

    expect(parsed.events).toEqual([{ type: 'text_delta', delta: 'a', seq: 2, at: 2 }])
    expect(parsed.consumed).toBe(chunk.length)
  })

  test('refuses a line that is not JSON', () => {
    expect(() => parseBridgeEvents(encode('not json\n'))).toThrow('not JSON')
  })

  test('consumes nothing until a line is complete', () => {
    expect(parseBridgeEvents(encode('{"type":"mess'))).toEqual({ events: [], consumed: 0 })
    expect(parseBridgeEvents(new Uint8Array())).toEqual({ events: [], consumed: 0 })
  })
})

describe('clipToolOutput', () => {
  test('keeps short output and cuts the middle of long output', () => {
    expect(clipToolOutput('ok')).toBe('ok')

    const clipped = clipToolOutput(`START${'x'.repeat(BRIDGE_MAX_TOOL_OUTPUT * 2)}END`)

    expect(clipped.startsWith('START')).toBe(true)
    expect(clipped.endsWith('END')).toBe(true)
    expect(clipped.length).toBeLessThan(BRIDGE_MAX_TOOL_OUTPUT + 100)
  })
})

describe('decodeTurnRequest', () => {
  const turn = { harness: 'claude-code', prompt: 'Go.', cwd: '/workspace/.wt/run/shop' }

  test('reads the plugin folders a turn names, and passes over what is not one', () => {
    expect(
      decodeTurnRequest({ ...turn, plugins: ['/skills/house', 7, '/skills/more'] })?.plugins,
    ).toEqual(['/skills/house', '/skills/more'])

    expect(decodeTurnRequest(turn)?.plugins).toBeUndefined()
    expect(decodeTurnRequest({ ...turn, plugins: 'house' })?.plugins).toBeUndefined()
  })

  test('reads the plan and preview tools a turn is given, and its worktree', () => {
    const given = decodeTurnRequest({
      ...turn,
      shuttleTools: { updatePlan: true, openPreview: true },
      worktree: '/workspace/.wt/run',
    })

    expect(given?.shuttleTools).toMatchObject({ updatePlan: true, openPreview: true })
    expect(given?.worktree).toBe('/workspace/.wt/run')
    expect(decodeTurnRequest(turn)?.worktree).toBeUndefined()

    expect(
      decodeTurnRequest({ ...turn, shuttleTools: {} })?.shuttleTools?.updatePlan,
    ).toBeUndefined()
  })
})

/** Why `readPlanItems` refused `items`, or null when it read them. */
function problem(items: readonly JsonValue[]): string | null {
  const read = readPlanItems({ items })

  return read.ok ? null : read.problem
}

describe('readPlanItems', () => {
  const build = {
    id: 'build',
    title: 'Build the page',
    status: 'in_progress',
  } as const satisfies BridgePlanItem

  test('reads the whole plan in order, dropping an empty detail', () => {
    expect(
      readPlanItems({
        items: [
          { ...build, detail: '' },
          {
            id: 'ship',
            title: ' Open a pull request ',
            status: 'pending',
            detail: 'After review.',
          },
        ],
      }),
    ).toEqual({
      ok: true,
      items: [
        build,
        { id: 'ship', title: 'Open a pull request', status: 'pending', detail: 'After review.' },
      ],
    })

    expect(readPlanItems({ items: [] })).toEqual({ ok: true, items: [] })
  })

  test('refuses the whole plan, saying why, when any item breaks a rule', () => {
    expect(problem([build, build])).toContain('Two items')
    expect(problem([{ ...build, id: 'not an id' }])).toContain('not an item id')
    expect(problem([{ ...build, title: ' ' }])).toContain('title')
    expect(problem([{ ...build, status: 'done' }])).toContain('status')
    expect(problem([{ ...build, detail: 'x'.repeat(1_001) }])).toContain('detail')
    expect(problem(['build'])).toContain('Each item')

    expect(
      problem(Array.from({ length: 51 }, (_, at) => ({ ...build, id: `item-${at}` }))),
    ).toContain('at most 50')

    expect(readPlanItems({})).toEqual({
      ok: false,
      problem: 'Give the whole plan as items, in order.',
    })
  })
})

describe('decodePreviewTarget', () => {
  test('reads a port, with its page when not the root, or an HTML file in the worktree', () => {
    expect(decodePreviewTarget({ port: 5173 })).toEqual({ port: 5173 })
    expect(decodePreviewTarget({ port: 5173, path: '/' })).toEqual({ port: 5173 })

    expect(decodePreviewTarget({ port: 5173, path: '/settings' })).toEqual({
      port: 5173,
      path: '/settings',
    })

    expect(decodePreviewTarget({ file: 'shop/mock.html' })).toEqual({ file: 'shop/mock.html' })
  })

  test('refuses what cannot be opened', () => {
    expect(decodePreviewTarget({ port: 0 })).toBeUndefined()
    expect(decodePreviewTarget({ port: 70_000 })).toBeUndefined()
    expect(decodePreviewTarget({ port: 80.5 })).toBeUndefined()
    expect(decodePreviewTarget({ port: 3000, path: 'settings' })).toBeUndefined()
    expect(decodePreviewTarget({ port: 3000, file: 'shop/mock.html' })).toBeUndefined()
    expect(decodePreviewTarget({ file: '/etc/hosts.html' })).toBeUndefined()
    expect(decodePreviewTarget({ file: 'shop/../../secret.html' })).toBeUndefined()
    expect(decodePreviewTarget({ file: 'shop/readme.md' })).toBeUndefined()
    expect(decodePreviewTarget({})).toBeUndefined()
  })
})

describe('decodeSteer', () => {
  test('reads a message and the files sent with it', () => {
    expect(
      decodeSteer({
        messageId: 'msg_1',
        text: 'Use bun',
        attachments: [{ path: '/tmp/a.png', mediaType: 'image/png', name: 'a.png' }, { path: 7 }],
      }),
    ).toEqual({
      messageId: 'msg_1',
      text: 'Use bun',
      attachments: [{ path: '/tmp/a.png', mediaType: 'image/png', name: 'a.png' }],
    })
  })

  test('refuses an id that could leave the steer folder, and a message without text', () => {
    expect(decodeSteer({ messageId: '../escape', text: 'x' })).toBeUndefined()
    expect(decodeSteer({ messageId: 'msg_1' })).toBeUndefined()
    expect(decodeSteer('msg_1')).toBeUndefined()
  })
})

describe('decodeQuestions', () => {
  const question = {
    header: 'Database',
    question: 'Which database should the cache use?',
    options: [
      { label: 'Redis', description: 'Fast, one more service.' },
      { label: 'Postgres', description: 'Already running.' },
    ],
    multiSelect: false,
  }

  test('reads one to four questions with two to four options each', () => {
    expect(decodeQuestions({ questions: [question] })).toEqual([question])

    expect(decodeQuestions({ questions: [{ ...question, multiSelect: 'yes' }] })).toEqual([
      { ...question, multiSelect: false },
    ])
  })

  test('refuses the whole call when any question is not one', () => {
    const oneOption = { ...question, options: question.options.slice(0, 1) }

    expect(decodeQuestions({ questions: [question, oneOption] })).toBeUndefined()
    expect(decodeQuestions({ questions: [] })).toBeUndefined()

    expect(
      decodeQuestions({ questions: Array.from({ length: 5 }, () => question) }),
    ).toBeUndefined()

    expect(decodeQuestions({ questions: [{ ...question, header: '  ' }] })).toBeUndefined()
  })

  test('cuts text that runs past its limit rather than refusing it', () => {
    const [decoded] =
      decodeQuestions({ questions: [{ ...question, header: 'h'.repeat(40) }] }) ?? []

    expect(decoded?.header).toBe('h'.repeat(30))
  })
})

describe('decodeAskAnswer', () => {
  test('reads each kind of answer', () => {
    expect(
      decodeAskAnswer({
        kind: 'answered',
        answers: [{ question: 'Which?', selected: ['Redis', 3], other: 'Or memcached' }],
      }),
    ).toEqual({
      kind: 'answered',
      answers: [{ question: 'Which?', selected: ['Redis'], other: 'Or memcached' }],
    })

    expect(decodeAskAnswer({ kind: 'deferred' })).toEqual({ kind: 'deferred' })

    expect(decodeAskAnswer({ kind: 'cancelled' })).toEqual({
      kind: 'cancelled',
      reason: 'the question was cancelled',
    })

    expect(decodeAskAnswer({ kind: 'maybe' })).toBeUndefined()
  })
})

describe('steering events', () => {
  test('carry the messages a turn delivered and the questions an agent asked', () => {
    const lines: BridgeEventBody[] = [
      { type: 'steer_delivered', messageId: 'msg_1' },
      { type: 'steer_held', messageId: 'msg_2', reason: 'the run ended' },
      {
        type: 'user_question',
        id: '1f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e',
        questions: [
          {
            header: 'Scope',
            question: 'Fix the tests too?',
            options: [
              { label: 'Yes', description: '' },
              { label: 'No', description: 'Leave them.' },
            ],
            multiSelect: false,
          },
        ],
      },
      {
        type: 'plan_updated',
        id: '2f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e',
        items: [{ id: 'build', title: 'Build the page', status: 'completed' }],
      },
      {
        type: 'preview_opened',
        id: '3f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e',
        target: { port: 5173, path: '/settings' },
      },
      {
        type: 'preview_opened',
        id: '4f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e',
        target: { file: 'shop/mock.html' },
      },
      { type: 'turn_done', status: 'completed', text: 'Done.', deliveredMessageIds: ['msg_1'] },
    ]

    const stamped = lines.map((line, at) => ({ ...line, seq: at + 1, at }))

    const parsed = parseBridgeEvents(
      encode(stamped.map((line) => `${JSON.stringify(line)}\n`).join('')),
    )

    expect(parsed.events).toEqual(stamped)
  })
})

describe('plan and preview events', () => {
  const id = '5f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e'

  test('are refused when their id could not name a file, or what they carry is not whole', () => {
    expect(decodePlan({ id, items: [] })).toEqual({ id, items: [] })
    expect(decodePlan({ id: '../x', items: [] })).toBeUndefined()

    // What the session answers a plan with: the plan as recorded, or why it was refused.
    const recorded = [{ id: 'build', title: 'Build the page', status: 'pending' } as const]

    expect(decodePlanAnswer({ kind: 'recorded', items: recorded })).toEqual({
      kind: 'recorded',
      items: recorded,
    })

    expect(decodePlanAnswer({ kind: 'refused', reason: 'Too many.' })).toEqual({
      kind: 'refused',
      reason: 'Too many.',
    })

    expect(decodePlanAnswer({ kind: 'recorded', items: [{ id: 'a' }] })).toBeUndefined()
    expect(decodePlanAnswer({ kind: 'refused' })).toBeUndefined()
    expect(decodePlanAnswer({ kind: 'other' })).toBeUndefined()
    expect(decodePlan({ id, items: [{ id: 'a' }] })).toBeUndefined()

    expect(decodePreview({ id, target: { port: 3000 } })).toEqual({ id, target: { port: 3000 } })
    expect(decodePreview({ id: 'x', target: { port: 3000 } })).toBeUndefined()
    expect(decodePreview({ id, target: {} })).toBeUndefined()
    expect(decodePreview({ id })).toBeUndefined()

    const unread = parseBridgeEvents(
      encode(
        `${JSON.stringify({ type: 'preview_opened', id, target: { port: 0 }, seq: 1, at: 1 })}\n`,
      ),
    )

    expect(unread.events).toEqual([])
  })
})
