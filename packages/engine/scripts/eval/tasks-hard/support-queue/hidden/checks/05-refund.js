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

function refund(today) {
  const { bookings, place } = house([{ ...garden, priceCents: 10001 }])

  place('2024-05-20', '2024-05-21')

  return bookings.cancel('b1', today)
}

test('everything at 14 days or more', () => {
  assert.equal(refund('2024-05-05'), 10001)
  assert.equal(refund('2024-05-06'), 10001)
})

test('half from 13 days to 7', () => {
  assert.equal(refund('2024-05-07'), 5001)
  assert.equal(refund('2024-05-13'), 5001)
})

test('nothing after that', () => {
  assert.equal(refund('2024-05-14'), 0)
  assert.equal(refund('2024-05-20'), 0)
})
