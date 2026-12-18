import { taxOn } from './tax.js'

/**
 * A customer's statement: which of the invoices are theirs, what they come to, and the tax at
 * each rate.
 */
export function buildStatement(customer, invoices) {
  const mine = invoices.filter((invoice) => invoice.customer === customer)
  const netByRate = new Map()

  for (const invoice of mine) {
    for (const line of invoice.lines) {
      const soFar = netByRate.get(line.taxBasisPoints) ?? 0

      netByRate.set(line.taxBasisPoints, soFar + line.quantity * line.unitCents)
    }
  }

  const taxByRate = {}
  let net = 0
  let tax = 0

  for (const [rate, amount] of netByRate) {
    taxByRate[rate] = taxOn(amount, rate)
    net += amount
    tax += taxByRate[rate]
  }

  return {
    customer,
    invoices: mine.map((invoice) => invoice.number),
    net,
    taxByRate,
    tax,
    gross: net + tax,
  }
}
