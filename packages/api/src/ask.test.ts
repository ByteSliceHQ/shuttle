import { describe, expect, test } from 'bun:test'

import {
  ASK_USER_SCHEMA_KEY,
  AskUserGateQuestions,
  AskUserInput,
  askUserAnswerText,
  askUserGate,
  askUserTextAnswers,
} from './ask'

const database = {
  header: 'Database',
  question: 'Which database should the cache use?',
  options: [
    { label: 'Redis', description: 'Fast, one more service.' },
    { label: 'Postgres', description: 'Already running.' },
  ],
  multiSelect: false,
}

const checks = {
  header: 'Checks',
  question: 'Which checks should run?',
  options: [
    { label: 'Lint', description: '' },
    { label: 'Tests', description: '' },
  ],
  multiSelect: true,
}

describe('AskUserInput', () => {
  test('takes one to four questions with two to four options each', () => {
    expect(AskUserInput.safeParse({ questions: [database, checks] }).success).toBe(true)
    expect(AskUserInput.safeParse({ questions: [] }).success).toBe(false)

    expect(
      AskUserInput.safeParse({
        questions: [{ ...database, options: database.options.slice(0, 1) }],
      }).success,
    ).toBe(false)

    expect(
      AskUserInput.safeParse({ questions: [{ ...database, header: 'h'.repeat(31) }] }).success,
    ).toBe(false)
  })
})

describe('askUserGate', () => {
  test('asks one question by its own words', () => {
    const gate = askUserGate({ questions: [database] })

    expect(gate.title).toBe('Which database should the cache use?')
    expect(gate).not.toHaveProperty('description')
    expect(gate.actions.map((action) => action.id)).toEqual(['answer', 'defer'])
  })

  test('names each of several questions, and carries them for a page to draw', () => {
    const gate = askUserGate({ questions: [database, checks] })

    expect(gate.title).toBe('Questions')

    expect(gate.description).toBe(
      'Database: Which database should the cache use?\nChecks: Which checks should run?',
    )

    expect(AskUserGateQuestions.parse(gate.schema)[ASK_USER_SCHEMA_KEY]).toEqual({
      questions: [database, checks],
    })
  })

  test("is told apart from another gate's schema", () => {
    expect(AskUserGateQuestions.safeParse({ type: 'object' }).success).toBe(false)
  })
})

describe('answers', () => {
  test('words alone answer every question as "Other"', () => {
    expect(askUserTextAnswers([database, checks], 'Ask me later')).toEqual({
      answers: [
        { question: database.question, selected: [], other: 'Ask me later' },
        { question: checks.question, selected: [], other: 'Ask me later' },
      ],
    })
  })

  test('read as one line per question, led by the question when there are several', () => {
    expect(
      askUserAnswerText({ answers: [{ question: database.question, selected: ['Postgres'] }] }),
    ).toBe('Postgres')

    expect(
      askUserAnswerText({
        answers: [
          { question: database.question, selected: ['Redis'] },
          { question: checks.question, selected: ['Lint'], other: ' Typecheck too ' },
        ],
      }),
    ).toBe(`${database.question} Redis\n${checks.question} Lint, Typecheck too`)

    expect(
      askUserAnswerText({ answers: [{ question: 'Which?', selected: [], other: '  ' }] }),
    ).toBe('(no answer)')
  })
})
