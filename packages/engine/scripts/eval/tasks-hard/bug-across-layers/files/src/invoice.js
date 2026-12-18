import { taxOn } from './tax.js'

/** One line's net, tax and gross, in cents. A credit line has a negative quantity. */
export function lineAmounts(line) {
  const net = line.quantity * line.unitCents
  const tax = taxOn(net, line.taxBasisPoints)

  return { net, tax, gross: net + tax }
}

/** An invoice's net, tax and gross, in cents. */
export function invoiceTotals(invoice) {
  let net = 0
  let tax = 0

  for (const line of invoice.lines) {
    const amounts = lineAmounts(line)

    net += amounts.net
    tax += amounts.tax
  }

  return { net, tax, gross: net + tax }
}
