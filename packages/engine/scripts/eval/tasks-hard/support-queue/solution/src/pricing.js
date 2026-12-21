import { nightsOf, weekdayOf } from './dates.js'
import { applyVoucher } from './vouchers.js'

const WEEKEND = [5, 6]
const LONG_STAY_NIGHTS = 7

function nightCents(room, night) {
  return WEEKEND.includes(weekdayOf(night)) ? Math.round(room.priceCents * 1.2) : room.priceCents
}

/** What a stay costs before any voucher, in cents. */
export function priceStay(room, { from, to, guests }) {
  const nights = nightsOf(from, to)
  const extraGuests = Math.max(0, guests - room.includedGuests)

  const full = nights.reduce((sum, night) => sum + nightCents(room, night), 0)
  const discounted = nights.length >= LONG_STAY_NIGHTS ? Math.round(full * 0.9) : full

  return discounted + nights.length * extraGuests * room.extraGuestCents
}

/** What a stay costs, with a voucher if there is one. `madeOn` is the day it was booked. */
export function priceBooking(room, stay, voucher, madeOn) {
  const cents = priceStay(room, stay)

  return voucher === null ? cents : applyVoucher(cents, voucher, madeOn)
}
