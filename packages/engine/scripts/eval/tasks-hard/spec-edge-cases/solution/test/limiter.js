import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createLimiter } from '../src/limiter.js'
import { createServer } from '../src/server.js'

test('allows up to the capacity, then refuses', () => {
  const limiter = createLimiter({ capacity: 2, refillPerSecond: 1, now: () => 5000 })

  assert.deepEqual(limiter.take('a'), { allowed: true, remaining: 1 })
  assert.deepEqual(limiter.take('a'), { allowed: true, remaining: 0 })
  assert.deepEqual(limiter.take('a'), { allowed: false, retryAfterMs: 1000 })
  assert.equal(limiter.take('b').allowed, true)
})

test('a bucket refills as time passes', () => {
  let at = 5000
  const limiter = createLimiter({ capacity: 1, refillPerSecond: 1, now: () => at })

  assert.equal(limiter.take('a').allowed, true)
  assert.equal(limiter.take('a').allowed, false)

  at = 6000

  assert.equal(limiter.take('a').allowed, true)
})

test('the server lets five requests through and refuses the sixth', () => {
  const server = createServer({
    now: () => 5000,
    route: () => ({ status: 200, headers: {}, body: 'ok' }),
  })

  const request = { ip: '203.0.113.7', path: '/' }

  for (let count = 0; count < 5; count += 1) {
    assert.equal(server.handle(request).status, 200)
  }

  assert.equal(server.handle(request).status, 429)
  assert.equal(server.handle({ ip: '203.0.113.8', path: '/' }).status, 200)
})
