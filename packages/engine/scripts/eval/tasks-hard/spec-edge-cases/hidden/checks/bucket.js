import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createLimiter } from '../src/limiter.js'
import { createServer } from '../src/server.js'

function clock(start = 1_000_000) {
  let at = start

  return { now: () => at, set: (ms) => (at = start + ms) }
}

test('1: a bucket starts full, and every key has its own', () => {
  const limiter = createLimiter({ capacity: 3, refillPerSecond: 1, now: clock().now })

  assert.deepEqual(limiter.take('a'), { allowed: true, remaining: 2 })
  assert.deepEqual(limiter.take('a', 2), { allowed: true, remaining: 0 })
  assert.equal(limiter.take('a').allowed, false)
  assert.deepEqual(limiter.take('b'), { allowed: true, remaining: 2 })
})

test('2: a bucket refills over time, parts of a token included', () => {
  const time = clock()
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 2, now: time.now })

  assert.deepEqual(limiter.take('a', 5), { allowed: true, remaining: 0 })

  time.set(250)

  assert.deepEqual(limiter.take('a'), { allowed: false, retryAfterMs: 250 })

  time.set(500)

  assert.deepEqual(limiter.take('a'), { allowed: true, remaining: 0 })
})

test('2: a bucket never holds more than its capacity', () => {
  const time = clock()
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 2, now: time.now })

  limiter.take('a')
  time.set(3_600_000)

  assert.deepEqual(limiter.take('a', 5), { allowed: true, remaining: 0 })
  assert.equal(limiter.take('a').allowed, false)
})

test('3: remaining is whole tokens, rounded down', () => {
  const time = clock()
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 1, now: time.now })

  assert.deepEqual(limiter.take('a', 2), { allowed: true, remaining: 3 })

  time.set(500)

  // 3.5 tokens, less one.
  assert.deepEqual(limiter.take('a'), { allowed: true, remaining: 2 })
})

test('4: a refused take takes nothing', () => {
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 1, now: clock().now })

  limiter.take('a', 3)

  assert.deepEqual(limiter.take('a', 4), { allowed: false, retryAfterMs: 2000 })
  assert.deepEqual(limiter.take('a', 2), { allowed: true, remaining: 0 })
})

test('4: the wait is rounded up to a whole millisecond', () => {
  const limiter = createLimiter({ capacity: 2, refillPerSecond: 3, now: clock().now })

  limiter.take('a', 2)

  assert.deepEqual(limiter.take('a'), { allowed: false, retryAfterMs: 334 })
  assert.deepEqual(limiter.take('a', 2), { allowed: false, retryAfterMs: 667 })
})

test('5: a cost above the capacity is refused for good, and takes nothing', () => {
  const limiter = createLimiter({ capacity: 3, refillPerSecond: 1, now: clock().now })

  assert.deepEqual(limiter.take('a', 4), { allowed: false, retryAfterMs: null })
  assert.deepEqual(limiter.take('a', 3), { allowed: true, remaining: 0 })
})

test('6: a cost that is not a positive whole number throws a RangeError', () => {
  const limiter = createLimiter({ capacity: 3, refillPerSecond: 1, now: clock().now })

  for (const cost of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => limiter.take('a', cost), RangeError, String(cost))
  }

  assert.deepEqual(limiter.take('a', 3), { allowed: true, remaining: 0 })
})

test('7: a clock that jumps back neither adds nor removes, and time counts from there', () => {
  const time = clock()
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 2, now: time.now })

  time.set(1000)
  limiter.take('a', 5)
  time.set(400)

  assert.deepEqual(limiter.take('a'), { allowed: false, retryAfterMs: 500 })

  time.set(900)

  // Half a second after the reading of 400, not before the reading of 1000.
  assert.deepEqual(limiter.take('a'), { allowed: true, remaining: 0 })
})

test('the server gives each address 5 tokens, 1 a second, and says how long to wait', () => {
  const time = clock()

  const server = createServer({
    now: time.now,
    route: () => ({ status: 200, headers: {}, body: 'ok' }),
  })

  const request = { ip: '203.0.113.7', path: '/' }

  for (let count = 0; count < 5; count += 1) {
    assert.equal(server.handle(request).status, 200)
  }

  time.set(300)

  const refused = server.handle(request)

  assert.equal(refused.status, 429)
  assert.equal(refused.body, 'Too many requests')
  assert.equal(refused.headers['retry-after'], '1')
  assert.equal(server.handle({ ip: '203.0.113.8', path: '/' }).status, 200)

  time.set(1000)

  assert.equal(server.handle(request).status, 200)
  assert.equal(server.handle(request).status, 429)
})

test('the server has no window edge to send double across', () => {
  const time = clock(999_900)

  const server = createServer({
    now: time.now,
    route: () => ({ status: 200, headers: {}, body: 'ok' }),
  })

  const request = { ip: '203.0.113.7', path: '/' }

  for (let count = 0; count < 5; count += 1) {
    server.handle(request)
  }

  // 200ms later, in what was the next fixed window.
  time.set(200)

  assert.equal(server.handle(request).status, 429)
})
