import { invoiceFor } from './invoices.js'

/**
 * What each customer has been invoiced in all, as a list of `{ customer, totalCents }` with the
 * biggest first and names in alphabetical order where the totals are equal.
 */
export async function revenueByCustomer(db) {
  const keys = await db.keys('order:')
  const totals = new Map()

  // One at a time, in key order, so a failure names the first order that could not be read.
  for (const key of keys) {
    const invoice = await invoiceFor(db, key.slice('order:'.length))

    totals.set(invoice.customer, (totals.get(invoice.customer) ?? 0) + invoice.totalCents)
  }

  return [...totals]
    .map(([customer, totalCents]) => ({ customer, totalCents }))
    .sort((a, b) => b.totalCents - a.totalCents || a.customer.localeCompare(b.customer))
}
