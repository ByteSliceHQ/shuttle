import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatDuration, parseDuration } from '../src/duration.js'

test('one unit, in seconds', () => {
  assert.equal(parseDuration('90s'), 90)
  assert.equal(parseDuration('5m'), 300)
  assert.equal(parseDuration('2h'), 7200)
})

test('combinations, in seconds', () => {
  assert.equal(parseDuration('1h30m'), 5400)
  assert.equal(parseDuration('2h5m10s'), 7510)
  assert.equal(parseDuration('1m30s'), 90)
})

test('days, ahead of hours', () => {
  assert.equal(parseDuration('1d'), 86_400)
  assert.equal(parseDuration('1d2h'), 93_600)
  assert.equal(parseDuration('2d3h4m5s'), 183_845)
})

test('bad input is null, and never throws', () => {
  for (const text of ['', 'abc', '5', '5x', '30m1h', '2h1d', '1h1h', 'h', '1h 30m', '-5m']) {
    assert.equal(parseDuration(text), null, JSON.stringify(text))
  }
})

test('formatDuration is as it was', () => {
  assert.equal(formatDuration(5400), '1h30m')
  assert.equal(formatDuration(0), '0s')
})
