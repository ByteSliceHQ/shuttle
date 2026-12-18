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

test('a booking is no obstacle to itself', () => {
  const { bookings, place } = house()

  place('2024-05-06', '2024-05-09')

  const moved = bookings.move('b1', { from: '2024-05-07', to: '2024-05-10' })

  assert.equal(moved.from, '2024-05-07')
  assert.equal(bookings.get('b1').to, '2024-05-10')
})

test('another booking still is, and then nothing changes', () => {
  const { bookings, place } = house()

  place('2024-05-06', '2024-05-09')
  place('2024-05-09', '2024-05-11')

  const before = bookings.get('b1')

  assert.throws(() => bookings.move('b1', { from: '2024-05-07', to: '2024-05-10' }), /taken/)
  assert.deepEqual(bookings.get('b1'), before)
})
