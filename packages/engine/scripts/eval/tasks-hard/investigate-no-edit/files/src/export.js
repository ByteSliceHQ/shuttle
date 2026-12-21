import { dayOf, endOfMonth, startOfMonth } from './dates.js'
import { sumCents } from './totals.js'

/**
 * The sales that belong to a month, oldest first. `month` is 1 to 12. The export works in UTC:
 * a sale's `at` is an ISO instant, and a shop's own time zone only matters on its receipts.
 */
export function entriesFor(entries, year, month) {
  const from = startOfMonth(year, month).getTime()
  const to = endOfMonth(year, month).getTime()

  return entries
    .filter((entry) => {
      const at = Date.parse(entry.at)

      return at >= from && at <= to
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** A month's export: a row per sale and the total. */
export function exportMonth(entries, year, month) {
  const rows = entriesFor(entries, year, month)

  return {
    year,
    month,
    rows: rows.map((entry) => ({ id: entry.id, day: dayOf(entry.at), cents: entry.cents })),
    totalCents: sumCents(rows),
  }
}
