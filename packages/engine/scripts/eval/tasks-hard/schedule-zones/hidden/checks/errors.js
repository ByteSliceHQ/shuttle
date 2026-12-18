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

const refused = (expression, message) =>
  assert.throws(
    () => nextRuns(expression, { from: '2024-01-01T00:00:00Z' }),
    (error) => {
      assert.ok(error instanceof RangeError, `${expression}: ${error}`)
      assert.match(error.message, message)

      return true
    },
    expression,
  )

test('the number of fields', () => {
  refused('0 0 * *', /^expected 5 fields, got 4$/)
  refused('0 0 * * * *', /^expected 5 fields, got 6$/)
})

test('a value the field may not have', () => {
  refused('60 * * * *', /^minute:/)
  refused('* 24 * * *', /^hour:/)
  refused('* * 0 * *', /^day of month:/)
  refused('* * 32 * *', /^day of month:/)
  refused('* * * 13 *', /^month:/)
  refused('* * * * 8', /^day of week:/)
  refused('1,2,99 * * * *', /^minute:/)
})

test('a part that cannot be read', () => {
  refused('x * * * *', /^minute:/)
  refused('1.5 * * * *', /^minute:/)
  refused('-5 * * * *', /^minute:/)
  refused('1, * * * *', /^minute:/)
  refused('* * * MONDAY *', /^month:/)
  refused('* * * * JAN', /^day of week:/)
  refused('* 5-1 * * *', /^hour:/)
  refused('* * * * FRI-MON', /^day of week:/)
})

test('a step that is not a whole number above 0', () => {
  refused('*/0 * * * *', /^minute:/)
  refused('*/x * * * *', /^minute:/)
  refused('*/ * * * *', /^minute:/)
  refused('*/5/5 * * * *', /^minute:/)
})

test('L only in the day of month, with no step or range', () => {
  refused('L * * * *', /^minute:/)
  refused('* * * * L', /^day of week:/)
  refused('* * L/2 * *', /^day of month:/)
  refused('* * 1-L * *', /^day of month:/)
})

test('a time zone there is not', () => {
  assert.throws(
    () => nextRuns('0 0 * * *', { from: '2024-01-01T00:00:00Z', timeZone: 'Mars/Olympus' }),
    RangeError,
  )
})
