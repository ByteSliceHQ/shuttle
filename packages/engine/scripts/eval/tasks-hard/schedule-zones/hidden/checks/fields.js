import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nextRuns } from '../src/schedule.js'

/** The next runs, written without seconds: "2024-01-01T00:15Z". */
function runs(expression, from, count, timeZone) {
  return nextRuns(expression, { from, count, timeZone }).map((at) => {
    assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/)

    return at.replace(':00.000Z', 'Z')
  })
}

test('strictly after from, and one run when no count is given', () => {
  assert.deepEqual(nextRuns('0 * * * *', { from: '2024-01-01T00:00:00Z' }), [
    '2024-01-01T01:00:00.000Z',
  ])
  assert.deepEqual(nextRuns('* * * * *', { from: '2024-01-01T00:00:30.500Z' }), [
    '2024-01-01T00:01:00.000Z',
  ])
  assert.deepEqual(nextRuns('0 0 * * *', { from: '2023-12-31T23:59:59.999Z' }), [
    '2024-01-01T00:00:00.000Z',
  ])
})

test('a start with a step goes on to the highest value', () => {
  assert.deepEqual(runs('5/20 10-11 * * *', '2024-01-01T00:00:00Z', 7), [
    '2024-01-01T10:05Z',
    '2024-01-01T10:25Z',
    '2024-01-01T10:45Z',
    '2024-01-01T11:05Z',
    '2024-01-01T11:25Z',
    '2024-01-01T11:45Z',
    '2024-01-02T10:05Z',
  ])
})

test('lists of ranges, steps and values, without repeats', () => {
  assert.deepEqual(runs('10-30/10,50,20 8 * * *', '2024-01-01T00:00:00Z', 5), [
    '2024-01-01T08:10Z',
    '2024-01-01T08:20Z',
    '2024-01-01T08:30Z',
    '2024-01-01T08:50Z',
    '2024-01-02T08:10Z',
  ])
})

test('names in any case, alone and in ranges', () => {
  assert.deepEqual(runs('0 9 1 JAN,jul *', '2024-01-01T10:00:00Z', 2), [
    '2024-07-01T09:00Z',
    '2025-01-01T09:00Z',
  ])
  assert.deepEqual(runs('0 9 * * Thu-fri', '2024-01-01T00:00:00Z', 3), [
    '2024-01-04T09:00Z',
    '2024-01-05T09:00Z',
    '2024-01-11T09:00Z',
  ])
})

test('spaces around and between fields do not matter', () => {
  assert.deepEqual(runs('  0   9 * *   * ', '2024-01-01T00:00:00Z', 1), ['2024-01-01T09:00Z'])
})
