import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nextRuns } from '../src/schedule.js'

test('every quarter of an hour', () => {
  assert.deepEqual(nextRuns('*/15 * * * *', { from: '2024-01-01T00:00:00Z', count: 3 }), [
    '2024-01-01T00:15:00.000Z',
    '2024-01-01T00:30:00.000Z',
    '2024-01-01T00:45:00.000Z',
  ])
})

test('weekday mornings in New York', () => {
  assert.deepEqual(
    nextRuns('0 9 * * MON-FRI', {
      from: '2024-03-08T15:00:00Z',
      timeZone: 'America/New_York',
      count: 2,
    }),
    ['2024-03-11T13:00:00.000Z', '2024-03-12T13:00:00.000Z'],
  )
})
