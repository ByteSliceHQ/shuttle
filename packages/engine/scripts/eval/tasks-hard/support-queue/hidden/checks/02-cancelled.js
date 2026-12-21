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

import { searchRooms } from '../src/search.js'

test('a cancelled booking holds no room', () => {
  const { rooms, bookings, place } = house()

  place('2024-05-06', '2024-05-09')
  bookings.cancel('b1', '2024-01-02')

  assert.equal(
    searchRooms(rooms, bookings.list(), { from: '2024-05-06', to: '2024-05-09', guests: 1 }).length,
    2,
  )
  assert.equal(place('2024-05-06', '2024-05-09').id, 'b2')
})

test('others can be moved to its nights, and it cannot be moved itself', () => {
  const { bookings, place } = house()

  place('2024-05-06', '2024-05-09')
  place('2024-05-13', '2024-05-15')
  bookings.cancel('b1', '2024-01-02')

  assert.equal(bookings.move('b2', { from: '2024-05-06', to: '2024-05-08' }).from, '2024-05-06')
  assert.throws(() => bookings.move('b1', { from: '2024-06-06', to: '2024-06-08' }), /cancelled/)
})
