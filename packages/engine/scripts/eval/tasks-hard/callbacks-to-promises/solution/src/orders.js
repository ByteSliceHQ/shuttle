import { getCustomer } from './customers.js'

/**
 * Places an order, `{ id, customerId, items }` with each item `{ sku, quantity, unitCents }`,
 * and resolves with the order as stored. Rejects when it has no items or its customer is unknown.
 */
export async function placeOrder(db, order) {
  if (order.items.length === 0) {
    throw new Error('an order needs at least one item')
  }

  await getCustomer(db, order.customerId)

  const stored = { ...order, status: 'placed' }

  await db.put(`order:${order.id}`, stored)

  return stored
}

/** A customer's orders, in order of their ids. */
export async function ordersFor(db, customerId) {
  const keys = await db.keys('order:')
  const orders = await Promise.all(keys.map((key) => db.get(key)))

  return orders.filter((each) => each.customerId === customerId)
}
