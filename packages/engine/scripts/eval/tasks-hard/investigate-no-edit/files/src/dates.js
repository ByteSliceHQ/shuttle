/** The first instant of a month, in UTC. `month` is 1 to 12. */
export function startOfMonth(year, month) {
  return new Date(Date.UTC(year, month - 1, 1))
}

/** The end of a month, in UTC. `month` is 1 to 12. */
export function endOfMonth(year, month) {
  // Day 0 of the next month is the last day of this one.
  return new Date(Date.UTC(year, month, 0))
}

/** "2024-03-09" for an instant, in UTC. */
export function dayOf(instant) {
  return new Date(instant).toISOString().slice(0, 10)
}
