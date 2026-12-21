import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createLimiter } from '../src/limiter.js'
import { createServer } from '../src/server.js'

test('allows up to the limit in a window, then refuses', () => {
  const limiter = createLimiter({ limit: 2, windowMs: 1000, now: () => 5000 })

  assert.equal(limiter.allow('a'), true)
  assert.equal(limiter.allow('a'), true)
  assert.equal(limiter.allow('a'), false)
  assert.equal(limiter.allow('b'), true)
})

test('a new window starts the count again', () => {
  let at = 5000
  const limiter = createLimiter({ limit: 1, windowMs: 1000, now: () => at })

  assert.equal(limiter.allow('a'), true)
  assert.equal(limiter.allow('a'), false)

  at = 6000

  assert.equal(limiter.allow('a'), true)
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
