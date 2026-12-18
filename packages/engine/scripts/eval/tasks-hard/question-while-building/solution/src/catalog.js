import { createCache } from './cache.js'

/**
 * The shop's catalog. `fetchProduct(sku)` asks the warehouse, which is slow, and answers with
 * the product or null. `now` returns milliseconds. What the warehouse said is kept for a minute.
 */
export function createCatalog({ fetchProduct, now = Date.now }) {
  const cache = createCache({ capacity: 100, ttlMs: 60_000, now })

  async function lookup(sku) {
    if (cache.has(sku)) {
      return cache.get(sku)
    }

    const product = await fetchProduct(sku)

    cache.set(sku, product)

    return product
  }

  return {
    /** The product with this SKU, or null. */
    lookup,

    /** The price of a product in cents, or null when there is no such product. */
    async priceOf(sku) {
      const product = await lookup(sku)

      return product === null ? null : product.priceCents
    },
  }
}
