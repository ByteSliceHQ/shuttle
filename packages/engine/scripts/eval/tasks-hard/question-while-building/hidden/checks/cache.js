import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCache } from '../src/cache.js'
import { createCatalog } from '../src/catalog.js'

function clock(start = 1_000_000) {
  let at = start

  return { now: () => at, advance: (ms) => (at += ms) }
}

test('keeps what it is given', () => {
  const cache = createCache({ capacity: 3, ttlMs: 1000, now: clock().now })

  cache.set('a', 1)

  assert.equal(cache.get('a'), 1)
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.has('a'), true)
  assert.equal(cache.has('b'), false)
  assert.equal(cache.size(), 1)
})

test('delete takes an entry out', () => {
  const cache = createCache({ capacity: 3, ttlMs: 1000, now: clock().now })

  cache.set('a', 1)
  cache.delete('a')

  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.size(), 0)
})

test('a full cache drops the least recently used entry', () => {
  const cache = createCache({ capacity: 2, ttlMs: 1000, now: clock().now })

  cache.set('a', 1)
  cache.set('b', 2)
  cache.set('c', 3)

  assert.equal(cache.has('a'), false)
  assert.equal(cache.get('b'), 2)
  assert.equal(cache.get('c'), 3)
  assert.equal(cache.size(), 2)
})

test('get counts as a use', () => {
  const cache = createCache({ capacity: 2, ttlMs: 1000, now: clock().now })

  cache.set('a', 1)
  cache.set('b', 2)
  cache.get('a')
  cache.set('c', 3)

  assert.equal(cache.has('a'), true)
  assert.equal(cache.has('b'), false)
})

test('has does not count as a use', () => {
  const cache = createCache({ capacity: 2, ttlMs: 1000, now: clock().now })

  cache.set('a', 1)
  cache.set('b', 2)
  cache.has('a')
  cache.set('c', 3)

  assert.equal(cache.has('a'), false)
  assert.equal(cache.has('b'), true)
})

test('an entry expires a set time after it was last set, however often it is read', () => {
  const time = clock()
  const cache = createCache({ capacity: 3, ttlMs: 1000, now: time.now })

  cache.set('a', 1)
  time.advance(600)

  assert.equal(cache.get('a'), 1)

  time.advance(600)

  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.has('a'), false)
  assert.equal(cache.size(), 0)
})

test('an expired entry goes before a live one when room is needed', () => {
  const time = clock()
  const cache = createCache({ capacity: 2, ttlMs: 1000, now: time.now })

  cache.set('old', 1)
  time.advance(700)
  cache.set('live', 2)
  // `old` is now the more recently used of the two, and is about to expire.
  cache.get('old')
  time.advance(400)
  cache.set('new', 3)

  assert.equal(cache.get('live'), 2)
  assert.equal(cache.get('new'), 3)
  assert.equal(cache.get('old'), undefined)
  assert.equal(cache.size(), 2)
})

test('setting a key again replaces it, restarts its time and drops nothing', () => {
  const time = clock()
  const cache = createCache({ capacity: 2, ttlMs: 1000, now: time.now })

  cache.set('a', 1)
  cache.set('b', 2)
  time.advance(800)
  cache.set('a', 10)

  assert.equal(cache.size(), 2)
  assert.equal(cache.get('b'), 2)

  time.advance(400)

  // `b` has expired; `a` was set again 400ms ago.
  assert.equal(cache.get('a'), 10)
  assert.equal(cache.get('b'), undefined)
})

test('setting a key again makes it the most recently used', () => {
  const cache = createCache({ capacity: 2, ttlMs: 1000, now: clock().now })

  cache.set('a', 1)
  cache.set('b', 2)
  cache.set('a', 10)
  cache.set('c', 3)

  assert.equal(cache.has('b'), false)
  assert.equal(cache.get('a'), 10)
})

test('the catalog asks the warehouse at most once a minute for a SKU', async () => {
  const time = clock()
  const asked = []

  const catalog = createCatalog({
    now: time.now,
    fetchProduct: async (sku) => {
      asked.push(sku)

      return { sku, name: sku, priceCents: 500 }
    },
  })

  assert.equal((await catalog.lookup('bell-brass')).priceCents, 500)
  assert.equal(await catalog.priceOf('bell-brass'), 500)
  assert.equal((await catalog.lookup('bell-brass')).sku, 'bell-brass')
  assert.deepEqual(asked, ['bell-brass'])

  await catalog.lookup('pump-mini')
  time.advance(59_000)
  await catalog.lookup('bell-brass')

  assert.deepEqual(asked, ['bell-brass', 'pump-mini'])

  time.advance(2000)
  await catalog.lookup('bell-brass')

  assert.deepEqual(asked, ['bell-brass', 'pump-mini', 'bell-brass'])
})

test('the catalog keeps up to 100 SKUs', async () => {
  const time = clock()
  const asked = []

  const catalog = createCatalog({
    now: time.now,
    fetchProduct: async (sku) => {
      asked.push(sku)

      return { sku, name: sku, priceCents: 500 }
    },
  })

  for (let index = 0; index < 101; index += 1) {
    await catalog.lookup(`sku-${index}`)
  }

  await catalog.lookup('sku-100')
  await catalog.lookup('sku-1')

  assert.equal(asked.length, 101)

  await catalog.lookup('sku-0')

  assert.equal(asked.length, 102)
})
