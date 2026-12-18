import { addDays, daysBetween, nightsOf } from './dates.js'

/** How full the house was in a month, "2024-03", from 0 to 1. */
export function occupancy(rooms, bookings, month) {
  const first = `${month}-01`
  const next = `${addDays(first, 31).slice(0, 7)}-01`

  const slept = bookings
    .filter((booking) => booking.status !== 'cancelled' && booking.from.startsWith(month))
    .flatMap((booking) => nightsOf(booking.from, booking.to))
    .filter((night) => night < next)

  return slept.length / (rooms.length * daysBetween(first, next))
}
