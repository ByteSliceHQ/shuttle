import { daysBetween } from './dates.js'

/** What is paid back for a booking cancelled on `today`, in cents. */
export function refundFor(booking, today) {
  const notice = daysBetween(today, booking.from)

  if (notice >= 14) {
    return booking.totalCents
  }

  if (notice >= 7) {
    return Math.round(booking.totalCents / 2)
  }

  return 0
}
