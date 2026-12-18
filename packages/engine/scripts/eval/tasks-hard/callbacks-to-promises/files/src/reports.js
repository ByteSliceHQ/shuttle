import { invoiceFor } from './invoices.js'

/**
 * What each customer has been invoiced in all, as a list of `{ customer, totalCents }` with the
 * biggest first and names in alphabetical order where the totals are equal.
 */
export function revenueByCustomer(db, done) {
  db.keys('order:', (error, keys) => {
    if (error) {
      done(error)

      return
    }

    const totals = new Map()

    // One at a time, in key order, so a failure names the first order that could not be read.
    function next(index) {
      if (index === keys.length) {
        done(
          null,
          [...totals]
            .map(([customer, totalCents]) => ({ customer, totalCents }))
            .sort(
              (a, b) => b.totalCents - a.totalCents || a.customer.localeCompare(b.customer),
            ),
        )

        return
      }

      invoiceFor(db, keys[index].slice('order:'.length), (failed, invoice) => {
        if (failed) {
          done(failed)

          return
        }

        totals.set(invoice.customer, (totals.get(invoice.customer) ?? 0) + invoice.totalCents)
        next(index + 1)
      })
    }

    next(0)
  })
}
