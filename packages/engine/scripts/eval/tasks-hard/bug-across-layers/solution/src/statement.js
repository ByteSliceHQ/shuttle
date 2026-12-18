import { lineAmounts } from './invoice.js'

/**
 * A customer's statement: which of the invoices are theirs, what they come to, and the tax at
 * each rate.
 */
export function buildStatement(customer, invoices) {
  const mine = invoices.filter((invoice) => invoice.customer === customer)
  const taxByRate = {}
  let net = 0
  let tax = 0

  for (const invoice of mine) {
    for (const line of invoice.lines) {
      const amounts = lineAmounts(line)

      net += amounts.net
      tax += amounts.tax
      taxByRate[line.taxBasisPoints] = (taxByRate[line.taxBasisPoints] ?? 0) + amounts.tax
    }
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
