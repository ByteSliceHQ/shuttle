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

test('a time of day shown twice runs the first time only', () => {
  assert.deepEqual(runs('30 1 * * *', '2024-11-03T00:00:00Z', 2, 'America/New_York'), [
    '2024-11-03T05:30Z',
    '2024-11-04T06:30Z',
  ])
})

test('and does not run the second time when from is between the two', () => {
  assert.deepEqual(runs('30 1 * * *', '2024-11-03T05:45:00Z', 1, 'America/New_York'), [
    '2024-11-04T06:30Z',
  ])
})

test('with a star for the hour, it runs both times', () => {
  assert.deepEqual(runs('30 * * * *', '2024-11-03T04:45:00Z', 3, 'America/New_York'), [
    '2024-11-03T05:30Z',
    '2024-11-03T06:30Z',
    '2024-11-03T07:30Z',
  ])
})

test('every minute of a repeated hour comes before the hour after it', () => {
  assert.deepEqual(runs('0,30 * * * *', '2024-11-03T04:59:00Z', 5, 'America/New_York'), [
    '2024-11-03T05:00Z',
    '2024-11-03T05:30Z',
    '2024-11-03T06:00Z',
    '2024-11-03T06:30Z',
    '2024-11-03T07:00Z',
  ])
})

test('a clock that goes back by thirty minutes', () => {
  assert.deepEqual(runs('45 1 * * *', '2024-04-06T00:00:00Z', 2, 'Australia/Lord_Howe'), [
    '2024-04-06T14:45Z',
    '2024-04-07T15:15Z',
  ])
  assert.deepEqual(runs('45 * * * *', '2024-04-06T14:30:00Z', 3, 'Australia/Lord_Howe'), [
    '2024-04-06T14:45Z',
    '2024-04-06T15:15Z',
    '2024-04-06T16:15Z',
  ])
})
