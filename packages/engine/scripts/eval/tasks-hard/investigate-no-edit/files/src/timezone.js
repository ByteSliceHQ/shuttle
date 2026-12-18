/**
 * A shop's local day for an instant, given how far ahead of UTC the shop is in minutes. Used on
 * receipts only: the monthly export does not call this.
 */
export function localDay(instant, offsetMinutes) {
  return new Date(Date.parse(instant) + offsetMinutes * 60_000).toISOString().slice(0, 10)
}
