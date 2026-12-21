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

test('either day when both are given', () => {
  assert.deepEqual(runs('0 0 13 * FRI', '2024-09-01T00:00:00Z', 7), [
    '2024-09-06T00:00Z',
    '2024-09-13T00:00Z',
    '2024-09-20T00:00Z',
    '2024-09-27T00:00Z',
    '2024-10-04T00:00Z',
    '2024-10-11T00:00Z',
    '2024-10-13T00:00Z',
  ])
})

test('both days when one begins with a star, a step included', () => {
  assert.deepEqual(runs('0 0 */2 * MON', '2024-09-01T00:00:00Z', 4), [
    '2024-09-09T00:00Z',
    '2024-09-23T00:00Z',
    '2024-10-07T00:00Z',
    '2024-10-21T00:00Z',
  ])
})

test('a range over every day is still not a star', () => {
  assert.deepEqual(runs('0 0 1-31 * MON', '2024-09-01T00:00:00Z', 3), [
    '2024-09-02T00:00Z',
    '2024-09-03T00:00Z',
    '2024-09-04T00:00Z',
  ])
})

test('L is the last day of each month', () => {
  assert.deepEqual(runs('0 0 L * *', '2024-01-31T00:00:00Z', 3), [
    '2024-02-29T00:00Z',
    '2024-03-31T00:00Z',
    '2024-04-30T00:00Z',
  ])
  assert.deepEqual(runs('0 0 15,L 2 *', '2023-01-01T00:00:00Z', 3), [
    '2023-02-15T00:00Z',
    '2023-02-28T00:00Z',
    '2024-02-15T00:00Z',
  ])
})

test('Sunday is 0 and 7', () => {
  const sundays = ['2024-09-08T00:00Z', '2024-09-15T00:00Z']

  assert.deepEqual(runs('0 0 * * 0', '2024-09-01T00:00:00Z', 2), sundays)
  assert.deepEqual(runs('0 0 * * 7', '2024-09-01T00:00:00Z', 2), sundays)
  assert.deepEqual(runs('0 0 * * 5-7', '2024-09-01T00:00:00Z', 4), [
    '2024-09-06T00:00Z',
    '2024-09-07T00:00Z',
    '2024-09-08T00:00Z',
    '2024-09-13T00:00Z',
  ])
})

test('looks ten years ahead and no further', () => {
  assert.deepEqual(runs('0 0 29 2 *', '2096-03-01T00:00:00Z', 1), ['2104-02-29T00:00Z'])
  assert.deepEqual(runs('0 0 30 2 *', '2024-01-01T00:00:00Z', 3), [])
  assert.deepEqual(runs('0 0 29 2 *', '2024-03-01T00:00:00Z', 5), [
    '2028-02-29T00:00Z',
    '2032-02-29T00:00Z',
  ])
})
