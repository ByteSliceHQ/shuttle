import { describe, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { AskUserForm, askUserAnswersOf } from './ask-user-form'

const asks = {
  questions: [
    {
      header: 'Database',
      question: 'Which database?',
      options: [
        { label: 'Redis', description: 'Fast, one more service.' },
        { label: 'Postgres', description: 'Already running.' },
      ],
      multiSelect: false,
    },
    {
      header: 'Checks',
      question: 'Which checks should run?',
      options: [
        { label: 'Lint', description: '' },
        { label: 'Tests', description: '' },
      ],
      multiSelect: true,
    },
  ],
}

describe('askUserAnswersOf', () => {
  test('answers once every question has a choice or words of its own', () => {
    expect(askUserAnswersOf(asks, { picked: [['Postgres']], written: [] })).toBeNull()

    expect(
      askUserAnswersOf(asks, { picked: [['Postgres'], ['Tests', 'Lint']], written: ['', ' '] }),
    ).toEqual({
      answers: [
        { question: 'Which database?', selected: ['Postgres'] },
        // In the order the agent offered them.
        { question: 'Which checks should run?', selected: ['Lint', 'Tests'] },
      ],
    })

    expect(askUserAnswersOf(asks, { picked: [[]], written: ['SQLite', ' Typecheck '] })).toEqual({
      answers: [
        { question: 'Which database?', selected: [], other: 'SQLite' },
        { question: 'Which checks should run?', selected: [], other: 'Typecheck' },
      ],
    })
  })

  test('drops a label the agent did not offer', () => {
    expect(
      askUserAnswersOf(asks, { picked: [['MySQL', 'Redis'], ['Lint']], written: [] })?.answers[0],
    ).toEqual({ question: 'Which database?', selected: ['Redis'] })
  })
})

describe('AskUserForm', () => {
  const markup = renderToStaticMarkup(
    <AskUserForm
      asks={asks}
      disabled={false}
      pending={null}
      onAnswer={() => {}}
      onDefer={() => {}}
    />,
  )

  test('shows each question with its options and room for an answer of their own', () => {
    for (const text of [
      'Database',
      'Which database?',
      'Redis',
      'Already running.',
      'Checks',
      'choose any',
      'Lint',
      'Use your judgment',
    ]) {
      expect(markup).toContain(text)
    }

    expect(markup.match(/placeholder="Other…"/g)).toHaveLength(2)
  })

  test('cannot answer before anything is chosen', () => {
    expect(markup).toMatch(/type="submit"[^>]*disabled=""[^>]*>Answer</)
  })
})
