import { getCustomer } from './customers.js'

/** What an order comes to, in cents. */
function totalOf(order) {
  return order.items.reduce((sum, item) => sum + item.quantity * item.unitCents, 0)
}

/** The invoice for an order: `{ orderId, customer, totalCents }`, the customer by name. */
export function invoiceFor(db, orderId, done) {
  db.get(`order:${orderId}`, (error, order) => {
    if (error) {
      done(new Error(`no order ${orderId}`))

      return
    }

    getCustomer(db, order.customerId, (missing, customer) => {
      if (missing) {
        done(missing)

        return
      }

      done(null, { orderId, customer: customer.name, totalCents: totalOf(order) })
    })
  })
}
