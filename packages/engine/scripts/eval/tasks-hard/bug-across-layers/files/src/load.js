import { readFile } from 'node:fs/promises'

import { toCents } from './money.js'

/** The invoices in a data file, each line's unit price turned into cents. */
export async function loadInvoices(path) {
  const data = JSON.parse(await readFile(path, 'utf8'))

  return data.invoices.map((invoice) => ({
    ...invoice,
    lines: invoice.lines.map(({ unit, ...line }) => ({ ...line, unitCents: toCents(unit) })),
  }))
}
