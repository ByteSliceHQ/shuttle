import { describe, expect, test } from 'bun:test'

import { validateEventInputSync, type EventInput } from '@swirls/looms/core'

import type { TurnPayer } from '../llm'
import { shuttleCatalog } from './scope'
import { vendorStepEvent, withPayer } from './thinking-middleware'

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
