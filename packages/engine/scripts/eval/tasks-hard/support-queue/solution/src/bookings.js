import { isFree } from './availability.js'
import { daysBetween } from './dates.js'
import { priceBooking } from './pricing.js'
import { refundFor } from './refunds.js'

/**
 * The bookings of a house with these rooms. A booking is `{ id, roomId, guestId, from, to, guests,
 * note, madeOn, voucher, totalCents, status, reminded }`.
 */
export function createBookings({ rooms, guests }) {
  const byId = new Map()

  function roomWith(id) {
    const room = rooms.find((each) => each.id === id)

    if (room === undefined) {
      throw new Error(`no room ${id}`)
    }

    return room
  }

  function bookingWith(id) {
    const booking = byId.get(id)

    if (booking === undefined) {
      throw new Error(`no booking ${id}`)
    }

    return booking
  }

  function checkStay({ from, to }) {
    if (daysBetween(from, to) < 1) {
      throw new Error('a stay is at least one night')
    }
  }

  return {
    /** Books a room. `today` is the day it is done. */
    place({ roomId, guest, from, to, guests: count = 1, note = '', voucher = null }, today) {
      const room = roomWith(roomId)
      const stay = { from, to, guests: count }

      checkStay(stay)

      if (!isFree([...byId.values()], roomId, stay)) {
        throw new Error(`room ${roomId} is taken`)
      }

      const totalCents = priceBooking(room, stay, voucher, today)

      const booking = {
        id: `b${byId.size + 1}`,
        roomId,
        guestId: guests.findOrAdd(guest).id,
        ...stay,
        note,
        madeOn: today,
        voucher,
        totalCents,
        status: 'booked',
        reminded: false,
      }

      byId.set(booking.id, booking)

      return structuredClone(booking)
    },

    /** Moves a booking to other dates. */
    move(id, { from, to }) {
      const booking = bookingWith(id)

      if (booking.status === 'cancelled') {
        throw new Error(`booking ${id} is cancelled`)
      }

      checkStay({ from, to })

      const others = [...byId.values()].filter((each) => each.id !== id)

      if (!isFree(others, booking.roomId, { from, to })) {
        throw new Error(`room ${booking.roomId} is taken`)
      }

      const stay = { from, to, guests: booking.guests }

      booking.totalCents = priceBooking(
        roomWith(booking.roomId),
        stay,
        booking.voucher,
        booking.madeOn,
      )
      booking.from = from
      booking.to = to
      booking.reminded = false

      return structuredClone(booking)
    },

    /** Cancels a booking and answers with what is paid back, in cents. */
    cancel(id, today) {
      const booking = bookingWith(id)

      if (booking.status === 'cancelled') {
        throw new Error(`booking ${id} is cancelled`)
      }

      booking.status = 'cancelled'

      return refundFor(booking, today)
    },

    /** Records that a booking's guest has been reminded. */
    markReminded(id) {
      bookingWith(id).reminded = true
    },

    get(id) {
      return structuredClone(bookingWith(id))
    },

    list() {
      return [...byId.values()].map((booking) => structuredClone(booking))
    },
  }
}
