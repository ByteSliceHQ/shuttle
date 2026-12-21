import { getCustomer } from './customers.js'

/** What an order comes to, in cents. */
function totalOf(order) {
  return order.items.reduce((sum, item) => sum + item.quantity * item.unitCents, 0)
}

async function orderWith(db, orderId) {
  try {
    return await db.get(`order:${orderId}`)
  } catch {
    throw new Error(`no order ${orderId}`)
  }
}

/** The invoice for an order: `{ orderId, customer, totalCents }`, the customer by name. */
export async function invoiceFor(db, orderId) {
  const order = await orderWith(db, orderId)
  const customer = await getCustomer(db, order.customerId)

  return { orderId, customer: customer.name, totalCents: totalOf(order) }
}
