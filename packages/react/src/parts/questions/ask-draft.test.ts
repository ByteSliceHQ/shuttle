import { expect, test } from 'bun:test'

import { draftAnswers } from './ask-draft'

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

test('answers once every question has a choice or words of its own', () => {
  expect(draftAnswers(asks, { picked: [['Postgres']], written: [] })).toBeNull()

  expect(
    draftAnswers(asks, { picked: [['Postgres'], ['Tests', 'Lint']], written: ['', ' '] }),
  ).toEqual({
    answers: [
      { question: 'Which database?', selected: ['Postgres'] },
      // In the order the agent offered them.
      { question: 'Which checks should run?', selected: ['Lint', 'Tests'] },
    ],
  })

  expect(draftAnswers(asks, { picked: [[]], written: ['SQLite', ' Typecheck '] })).toEqual({
    answers: [
      { question: 'Which database?', selected: [], other: 'SQLite' },
      { question: 'Which checks should run?', selected: [], other: 'Typecheck' },
    ],
  })
})

test('drops a label the agent did not offer', () => {
  expect(
    draftAnswers(asks, { picked: [['MySQL', 'Redis'], ['Lint']], written: [] })?.answers[0],
  ).toEqual({ question: 'Which database?', selected: ['Redis'] })
})
