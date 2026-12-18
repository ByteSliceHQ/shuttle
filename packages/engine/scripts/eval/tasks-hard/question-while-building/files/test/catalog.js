import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCatalog } from '../src/catalog.js'

const products = {
  'bell-brass': { sku: 'bell-brass', name: 'Brass bell', priceCents: 1450 },
  'pump-mini': { sku: 'pump-mini', name: 'Mini pump', priceCents: 2300 },
}

const fetchProduct = async (sku) => products[sku] ?? null

test('looks a product up by its SKU', async () => {
  const catalog = createCatalog({ fetchProduct })

  assert.deepEqual(await catalog.lookup('bell-brass'), products['bell-brass'])
  assert.equal(await catalog.lookup('nope'), null)
})

test('knows what a product costs', async () => {
  const catalog = createCatalog({ fetchProduct })

  assert.equal(await catalog.priceOf('pump-mini'), 2300)
  assert.equal(await catalog.priceOf('nope'), null)
})
