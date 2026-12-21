import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBookings } from '../src/bookings.js'
import { createGuests } from '../src/guests.js'

const garden = { id: 'r1', name: 'Garden', sleeps: 3, includedGuests: 2, priceCents: 10000, extraGuestCents: 1500 }
const attic = { id: 'r2', name: 'Attic', sleeps: 2, includedGuests: 2, priceCents: 12000, extraGuestCents: 1500 }
const ines = { name: 'Ines', email: 'ines@example.com' }

function house(rooms = [garden, attic]) {
  const guests = createGuests()
  const bookings = createBookings({ rooms, guests })

  const place = (from, to, more = {}, today = '2024-01-01') =>
    bookings.place({ roomId: 'r1', guest: ines, from, to, ...more }, today)

  return { rooms, guests, bookings, place }
}

import { priceStay } from '../src/pricing.js'

test('the discount is on the nights only', () => {
  // Monday to Monday: 5 nights at 100 and 2 at 120, less a tenth, and 7 nights of one extra guest.
  const week = { from: '2024-05-06', to: '2024-05-13' }

  assert.equal(priceStay(garden, { ...week, guests: 2 }), 66600)
  assert.equal(priceStay(garden, { ...week, guests: 3 }), 66600 + 7 * 1500)
})

test('six nights have none', () => {
  assert.equal(priceStay(garden, { from: '2024-05-06', to: '2024-05-12', guests: 3 }), 64000 + 6 * 1500)
})

test('the same on a booking', () => {
  const { place } = house()

  assert.equal(place('2024-05-06', '2024-05-13', { guests: 3 }).totalCents, 77100)
})
