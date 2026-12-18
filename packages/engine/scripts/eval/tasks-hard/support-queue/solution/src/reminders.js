import { daysBetween } from './dates.js'

const REMIND_DAYS_BEFORE = 3

/**
 * Sends the reminders that are due on `today`, with `send(booking)`, and answers with the ids of
 * the bookings they were for. The job that calls this runs several times a day.
 */
export function sendReminders(bookings, today, send) {
  const due = bookings.list().filter((booking) => {
    const days = daysBetween(today, booking.from)

    return booking.status === 'booked' && !booking.reminded && days >= 1 && days <= REMIND_DAYS_BEFORE
  })

  for (const booking of due) {
    send(booking)
    bookings.markReminded(booking.id)
  }

  return due.map((booking) => booking.id)
}
