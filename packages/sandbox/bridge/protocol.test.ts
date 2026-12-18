import { describe, expect, test } from 'bun:test'

import {
  BRIDGE_MAX_TOOL_OUTPUT,
  clipToolOutput,
  decodeAskAnswer,
  decodeQuestions,
  decodeSteer,
  decodeTurnRequest,
  parseBridgeEvents,
  type BridgeEventBody,
} from './protocol'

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
      { type: 'turn_done', status: 'completed', text: 'Done.', deliveredMessageIds: ['msg_1'] },
    ]

    const stamped = lines.map((line, at) => ({ ...line, seq: at + 1, at }))

    const parsed = parseBridgeEvents(
      encode(stamped.map((line) => `${JSON.stringify(line)}\n`).join('')),
    )

    expect(parsed.events).toEqual(stamped)
  })
})
