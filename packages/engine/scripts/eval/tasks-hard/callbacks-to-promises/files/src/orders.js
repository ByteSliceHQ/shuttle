import { getCustomer } from './customers.js'

/**
 * Places an order, `{ id, customerId, items }` with each item `{ sku, quantity, unitCents }`,
 * and passes on the order as stored. An error when it has no items or its customer is unknown.
 */
export function placeOrder(db, order, done) {
  if (order.items.length === 0) {
    done(new Error('an order needs at least one item'))

    return
  }

  getCustomer(db, order.customerId, (error) => {
    if (error) {
      done(error)

      return
    }

    const stored = { ...order, status: 'placed' }

    db.put(`order:${order.id}`, stored, (failed) => {
      if (failed) {
        done(failed)

        return
      }

      done(null, stored)
    })
  })
}

/** A customer's orders, in order of their ids. */
export function ordersFor(db, customerId, done) {
  db.keys('order:', (error, keys) => {
    if (error) {
      done(error)

      return
    }

    const orders = []
    let waiting = keys.length
    let failed = false

    if (waiting === 0) {
      done(null, [])

      return
    }

    keys.forEach((key, index) => {
      db.get(key, (missing, order) => {
        if (failed) {
          return
        }

        if (missing) {
          failed = true
          done(missing)

          return
        }

        orders[index] = order
        waiting -= 1

        if (waiting === 0) {
          done(
            null,
            orders.filter((each) => each.customerId === customerId),
          )
        }
      })
    })
  })
}
