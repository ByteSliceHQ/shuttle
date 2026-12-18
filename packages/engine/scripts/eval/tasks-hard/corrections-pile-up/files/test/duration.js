import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatDuration } from '../src/duration.js'

test('formats hours, minutes and seconds, leaving out what is zero', () => {
  assert.equal(formatDuration(5400), '1h30m')
  assert.equal(formatDuration(90), '1m30s')
  assert.equal(formatDuration(7510), '2h5m10s')
})

test('nothing at all is 0s', () => {
  assert.equal(formatDuration(0), '0s')
})
