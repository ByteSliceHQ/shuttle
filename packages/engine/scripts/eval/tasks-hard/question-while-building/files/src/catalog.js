/**
 * The shop's catalog. `fetchProduct(sku)` asks the warehouse, which is slow, and answers with
 * the product or null. `now` returns milliseconds.
 */
export function createCatalog({ fetchProduct, now = Date.now }) {
  return {
    /** The product with this SKU, or null. */
    async lookup(sku) {
      return fetchProduct(sku)
    },

    /** The price of a product in cents, or null when there is no such product. */
    async priceOf(sku) {
      const product = await fetchProduct(sku)

      return product === null ? null : product.priceCents
    },
  }
}
