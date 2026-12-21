import { describe, expect, test } from 'bun:test'

import { validateEventInputSync, type EventInput } from '@swirls/looms/core'

import type { TurnPayer } from '../llm'
import { shuttleCatalog } from './scope'
import { vendorStepEvent, withPayer, withReplied } from './thinking-middleware'

describe('vendorStepEvent', () => {
  test('shapes tool steps like Looms tool events so the session view reuses its rendering', () => {
    expect(
      vendorStepEvent(
        {
          type: 'tool_started',
          toolCall: { id: 't1', name: 'bash', arguments: { command: 'ls' } },
        },
        3,
        'thr',
      ),
    ).toEqual({
      type: 'shuttle.vendor.tool_started',
      payload: { turn: 3, toolCall: { id: 't1', name: 'bash', arguments: { command: 'ls' } } },
      threadId: 'thr',
    })

    expect(
      vendorStepEvent({ type: 'tool_finished', toolCallId: 't1', result: 'a.ts' }, 3, 'thr'),
    ).toEqual({
      type: 'shuttle.vendor.tool_finished',
      payload: { turn: 3, toolCallId: 't1', result: 'a.ts' },
      threadId: 'thr',
    })
  })

  test('maps the other steps onto their events', () => {
    expect(
      vendorStepEvent({ type: 'started', harness: 'codex', label: 'Codex', model: 'm' }, 1, 'thr'),
    ).toMatchObject({
      type: 'shuttle.vendor.turn_started',
      payload: { turn: 1, harness: 'codex', label: 'Codex', model: 'm' },
    })

    expect(vendorStepEvent({ type: 'message', text: 'hi' }, 1, 'thr')).toMatchObject({
      type: 'shuttle.vendor.message',
      payload: { turn: 1, text: 'hi' },
    })

    expect(vendorStepEvent({ type: 'thought', text: 'hm', durationMs: 5 }, 1, 'thr')).toMatchObject(
      { type: 'shuttle.turn.thought', payload: { turn: 1, text: 'hm', durationMs: 5 } },
    )
  })
})

describe('withPayer', () => {
  const usage: EventInput = {
    type: 'agent.turn.usage',
    payload: { turn: 2, input: 120, output: 30, model: 'm' },
    threadId: 'thr',
  }

  test('follows each usage with who pays for it, and leaves every other event as it is', () => {
    const message: EventInput = { type: 'agent.message', payload: { turn: 2 }, threadId: 'thr' }

    expect(withPayer([message, usage], { kind: 'person', id: 'user_1' })).toEqual([
      message,
      usage,
      {
        type: 'shuttle.turn.billed',
        payload: {
          turn: 2,
          input: 120,
          output: 30,
          model: 'm',
          payer: { kind: 'person', id: 'user_1' },
        },
        threadId: 'thr',
      },
    ])
  })

  test('says who pays in a shape the session catalogue keeps, for a person, an organization or nobody', () => {
    const payers: readonly TurnPayer[] = [
      { kind: 'person', id: 'user_1' },
      { kind: 'organization', id: 'org1' },
      { kind: 'none' },
    ]

    for (const payer of payers) {
      const billed = withPayer([usage], payer)[1]

      if (billed === undefined) {
        throw new Error('no billed event')
      }

      expect(validateEventInputSync([shuttleCatalog], billed).payload).toMatchObject({ payer })
    }
  })
})

describe('withReplied', () => {
  const message: EventInput = { type: 'agent.message', payload: { turn: 4 }, threadId: 'thr_lead' }

  test('follows a reply with the thread it is on and the message it answers', () => {
    const reply: EventInput = {
      type: 'agent.reply',
      payload: { turn: 4, status: 'answered', text: 'Done', answered: ['m1', 'm2'], replyTo: 'm2' },
      threadId: 'thr_lead',
    }

    const replied = withReplied([message, reply])

    expect(replied).toEqual([
      message,
      reply,
      {
        type: 'shuttle.agent.replied',
        payload: { threadId: 'thr_lead', turn: 4, status: 'answered', replyTo: 'm2' },
        threadId: 'thr_lead',
      },
    ])

    const marker = replied[2]

    if (marker === undefined) {
      throw new Error('no replied event')
    }

    // The session catalogue keeps it as written.
    expect(validateEventInputSync([shuttleCatalog], marker).payload).toEqual(marker.payload)
  })

  test('says nothing of a message when the reply answers none, and leaves a turn with no reply alone', () => {
    const reply: EventInput = {
      type: 'agent.reply',
      payload: { turn: 1, status: 'failed', text: '', answered: [], error: 'no model' },
      threadId: 'thr_lead',
    }

    expect(withReplied([reply])[1]).toEqual({
      type: 'shuttle.agent.replied',
      payload: { threadId: 'thr_lead', turn: 1, status: 'failed' },
      threadId: 'thr_lead',
    })

    expect(withReplied([message])).toEqual([message])
  })
})
