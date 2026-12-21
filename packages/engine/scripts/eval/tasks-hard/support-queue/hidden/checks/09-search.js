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

const room = (id, name, priceCents) => ({ ...garden, id, name, priceCents })

test('cheapest first, and by name where the price is the same', () => {
  const rooms = [room('a', 'Loft', 10000), room('b', 'Nook', 9000), room('c', 'Barn', 10000), room('d', 'Hall', 120000)]
  const found = searchRooms(rooms, [], { from: '2024-05-06', to: '2024-05-07', guests: 1 })

  assert.deepEqual(
    found.map((each) => each.name),
    ['Nook', 'Barn', 'Loft', 'Hall'],
  )
})
