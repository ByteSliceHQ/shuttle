import { describe, expect, test } from 'bun:test'

import { askUserGate, type AskUserInput, type AskUserQuestion } from '@shuttle/api'

import { Ask, Shuttle, useAskState, type AskValue } from '../../index'
import type { ReplayEvent } from '../../replay/session-replay'
import { asking } from '../../testing/asking'
import { ENGINEER } from '../../testing/replayed-session'
import type { QuestionItem } from './kind'

const database: AskUserQuestion = {
  header: 'Database',
  question: 'Which database?',
  multiSelect: false,
  options: [
    { label: 'Redis', description: 'Fast.' },
    { label: 'Postgres', description: '' },
  ],
}

const checks: AskUserQuestion = {
  header: 'Checks',
  question: 'Which checks?',
  multiSelect: true,
  options: [
    { label: 'Lint', description: '' },
    { label: 'Tests', description: '' },
  ],
}

function asked(approvalId: string, input: AskUserInput): ReplayEvent {
  return {
    at: 3,
    type: 'approval.requested',
    threadId: ENGINEER,
    payload: { approvalId, ...askUserGate(input) },
  }
}

const inWords: ReplayEvent = {
  at: 3,
  type: 'approval.requested',
  threadId: ENGINEER,
  payload: { approvalId: 'a_1', title: `Is ${ENGINEER} to stop?`, actions: [] },
}

const answered: ReplayEvent = {
  at: 4,
  type: 'approval.decided',
  threadId: ENGINEER,
  payload: {
    approvalId: 'a_1',
    actionId: 'answer',
    outcome: 'approve',
    payload: { answers: [{ question: 'Which database?', selected: ['Redis'] }] },
  },
}

const deferred: ReplayEvent = {
  at: 4,
  type: 'approval.decided',
  threadId: ENGINEER,
  payload: { approvalId: 'a_1', actionId: 'defer', outcome: 'reject' },
}

const closed: ReplayEvent = {
  at: 4,
  type: 'approval.timed_out',
  threadId: ENGINEER,
  payload: { approvalId: 'a_1' },
}

/** A host's own card, with no class on anything. */
const plain = (item: QuestionItem) => (
  <Ask.Root key={item.id} item={item}>
    <Ask.Text />
    <Ask.Form>
      <Ask.Questions>
        {() => (
          <Ask.Question>
            <legend>
              <Ask.Header />
            </legend>
            <Ask.Options />
            <Ask.Other />
          </Ask.Question>
        )}
      </Ask.Questions>
      <Ask.Error />
      <Ask.Defer />
      <Ask.Submit />
    </Ask.Form>
    <Ask.Answered />
  </Ask.Root>
)

function Take({ take }: { take: (ask: AskValue) => void }) {
  take(useAskState())

  return null
}

const take = (then: (ask: AskValue) => void) => (item: QuestionItem) => (
  <Ask.Root key={item.id} item={item}>
    <Take take={then} />
  </Ask.Root>
)

const card = (item: QuestionItem) => <Shuttle.QuestionCard key={item.id} item={item} />

describe('Ask', () => {
  test('is one thing to choose from, or words, with no look of its own', async () => {
    const { draw } = await asking(asked('a_1', { questions: [database] }))
    const html = draw(plain)

    expect(html).not.toMatch(/ (?:class|style)=/)
    expect(html).toStartWith('<div><span>Which database?</span><form>')
    expect(html).toMatch(/<div[^>]*role="radiogroup"[^>]*aria-label="Which database\?"/)
    expect(html.match(/role="radio" aria-checked="false"/g)).toHaveLength(2)
    expect(html).toContain('>Redis: Fast.</button>')
    expect(html).toContain('>Postgres</button>')
    expect(html).toContain('aria-label="Other answer: Which database?"')
    // Nothing is chosen yet.
    expect(html).toMatch(/<button type="submit" disabled="">Answer</)
    expect(html).toContain('<button type="button">Use your judgment</button>')
    expect(html).not.toContain('role="alert"')
  })

  test('leaves several questions to say theirs each in its own place', async () => {
    const { draw } = await asking(asked('a_1', { questions: [database, checks] }))
    const html = draw(plain)

    expect(html).toStartWith('<div><form><fieldset>')
    expect(html.match(/<fieldset>/g)).toHaveLength(2)
    // Any number of the second may be on, so they are buttons and not radios.
    expect(html.match(/role="radio"/g)).toHaveLength(2)
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2)

    const texts = draw((item) => (
      <Ask.Root key={item.id} item={item}>
        <Ask.Questions>{() => <Ask.Text />}</Ask.Questions>
      </Ask.Root>
    ))

    expect(texts).toBe('<div><span>Which database?</span><span>Which checks?</span></div>')
  })

  test('has nothing to choose from where the question is in plain words', async () => {
    const { draw } = await asking(inWords)
    const html = draw(plain)

    expect(html).toContain('<span>Is engineer to stop?</span>')
    expect(html).toContain('<fieldset><legend></legend><input aria-label="Is engineer to stop?"')
    expect(html).not.toContain('role="radio')
  })

  test('says what was answered once it is, and is no longer a form', async () => {
    const chosen = await asking(asked('a_1', { questions: [database] }), answered)

    expect(chosen.draw(plain)).toBe(
      '<div data-decided=""><span>Which database?</span><p>Redis</p></div>',
    )

    const left = await asking(asked('a_1', { questions: [database] }), deferred)

    expect(left.draw(plain)).toContain('<p data-deferred="">Left to the agent’s judgment</p>')
  })

  test('takes no answer once the agent stopped waiting, and keeps none that came after', async () => {
    const question = asked('a_1', { questions: [database] })
    const gone = '<p data-deferred="">The agent is no longer waiting for an answer</p>'

    const ended = await asking(question, closed)

    expect(ended.draw(plain)).toBe(`<div data-decided=""><span>Which database?</span>${gone}</div>`)

    expect(ended.draw(card)).toContain('The agent is no longer waiting for an answer')
    expect(ended.draw(card)).not.toContain('Waiting on you')

    const late = await asking(question, closed, { ...answered, at: 5 })

    expect(late.draw(plain)).toContain(gone)

    // Answered first, it stays answered.
    const inTime = await asking(question, answered, { ...closed, at: 5 })

    expect(inTime.draw(plain)).toContain('<p>Redis</p>')
  })

  test('sends the answers it is given, or leaves it to the agent', async () => {
    const { draw, signals } = await asking(asked('a_1', { questions: [database] }))
    const answers = { answers: [{ question: 'Which database?', selected: ['Redis'] }] }

    draw(take((ask) => ask.submit()))

    draw(
      take((ask) => {
        ask.submit(answers)
        ask.defer()
      }),
      true,
    )

    // Neither with nothing chosen, nor by someone who only watches.
    expect(signals).toEqual([])

    draw(take((ask) => ask.submit(answers)))
    draw(take((ask) => ask.defer()))
    await Bun.sleep(0)

    expect(signals.map(({ input }) => input['choice'])).toEqual([
      { actionId: 'answer', outcome: 'approve', payload: answers },
      { actionId: 'defer', outcome: 'reject' },
    ])
  })
})

describe('Shuttle’s card for a question', () => {
  test('shows each question with its options and room for an answer of their own', async () => {
    const { draw } = await asking(asked('a_1', { questions: [database, checks] }))
    const html = draw(card)

    for (const text of [
      'engineer asks',
      'Waiting on you',
      'Database',
      'Which database?',
      'Redis',
      'Fast.',
      'Checks',
      'choose any',
      'Lint',
      'Use your judgment',
    ]) {
      expect(html.replaceAll('<!-- -->', '')).toContain(text)
    }

    expect(html.match(/placeholder="Other…"/g)).toHaveLength(2)
    expect(html).toMatch(/type="submit"[^>]*disabled=""[^>]*>Answer</)
  })

  test('takes the place of its form with what was answered', async () => {
    const { draw } = await asking(asked('a_1', { questions: [database] }), answered)
    const html = draw(card)

    expect(html).toContain('>Redis</span>')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('Waiting on you')
  })

  test('is a box to write in for a question in plain words', async () => {
    const { draw } = await asking(inWords)

    expect(draw(card)).toMatch(/<textarea[^>]*placeholder="Type your answer…"/)
    expect(draw(card, true)).toMatch(/<textarea[^>]*disabled=""/)
  })
})
