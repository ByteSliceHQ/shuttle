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

test('a morning stays a morning when the offset changes', () => {
  assert.deepEqual(runs('0 9 * * *', '2024-03-09T00:00:00Z', 3, 'America/New_York'), [
    '2024-03-09T14:00Z',
    '2024-03-10T13:00Z',
    '2024-03-11T13:00Z',
  ])
})

test('the day is the day in the zone', () => {
  assert.deepEqual(runs('0 22 * * MON', '2024-01-01T00:00:00Z', 2, 'America/Los_Angeles'), [
    '2024-01-02T06:00Z',
    '2024-01-09T06:00Z',
  ])
  assert.deepEqual(runs('30 0 1 * *', '2024-01-15T00:00:00Z', 2, 'Asia/Kolkata'), [
    '2024-01-31T19:00Z',
    '2024-02-29T19:00Z',
  ])
})

test('a run earlier in the local day than from is found when the day differs from UTC', () => {
  assert.deepEqual(runs('0 1 * * *', '2024-06-01T11:30:00Z', 1, 'Pacific/Auckland'), [
    '2024-06-01T13:00Z',
  ])
  assert.deepEqual(runs('0 23 * * *', '2024-06-02T01:00:00Z', 1, 'America/New_York'), [
    '2024-06-02T03:00Z',
  ])
})
