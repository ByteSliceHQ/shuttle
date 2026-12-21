import { invoiceTotals } from './invoice.js'
import { formatCents } from './money.js'

/** A statement as the text a customer is sent: a line per invoice, then the totals. */
export function renderStatement(statement, invoices) {
  const listed = invoices.filter((invoice) => statement.invoices.includes(invoice.number))

  const rows = listed.map((invoice) => {
    const totals = invoiceTotals(invoice)

    return `${invoice.number}  ${invoice.date}  ${formatCents(totals.gross).padStart(12)}`
  })

  const rates = Object.entries(statement.taxByRate)
    .filter(([, cents]) => cents !== 0)
    .map(([rate, cents]) => `Tax at ${Number(rate) / 100}%  ${formatCents(cents).padStart(12)}`)

  return [
    `Statement for ${statement.customer}`,
    ...rows,
    `Net  ${formatCents(statement.net).padStart(12)}`,
    ...rates,
    `Total due  ${formatCents(statement.gross).padStart(12)}`,
  ].join('\n')
}
