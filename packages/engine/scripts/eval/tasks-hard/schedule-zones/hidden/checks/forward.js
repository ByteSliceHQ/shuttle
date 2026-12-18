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

test('a skipped time of day runs when the clock changes', () => {
  assert.deepEqual(runs('30 2 * * *', '2024-03-09T12:00:00Z', 2, 'America/New_York'), [
    '2024-03-10T07:00Z',
    '2024-03-11T06:30Z',
  ])
})

test('times skipped together are one run', () => {
  assert.deepEqual(runs('*/10 2 * * *', '2024-03-10T00:00:00Z', 3, 'America/New_York'), [
    '2024-03-10T07:00Z',
    '2024-03-11T06:00Z',
    '2024-03-11T06:10Z',
  ])
})

test('a skipped time and the time the clock changes to are one run', () => {
  assert.deepEqual(runs('0 2,3 * * *', '2024-03-10T00:00:00Z', 3, 'America/New_York'), [
    '2024-03-10T07:00Z',
    '2024-03-11T06:00Z',
    '2024-03-11T07:00Z',
  ])
})

test('with a star for the hour, a skipped time does not run', () => {
  assert.deepEqual(runs('*/30 */2 * * *', '2024-03-10T05:00:00Z', 3, 'America/New_York'), [
    '2024-03-10T05:30Z',
    '2024-03-10T08:00Z',
    '2024-03-10T08:30Z',
  ])
})

test('a clock that goes forward by thirty minutes', () => {
  assert.deepEqual(runs('15 2 * * *', '2024-10-05T00:00:00Z', 2, 'Australia/Lord_Howe'), [
    '2024-10-05T15:30Z',
    '2024-10-06T15:15Z',
  ])
})
