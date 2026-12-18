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

import { occupancy } from '../src/occupancy.js'

test('a stay counts in each month for the nights that are in it', () => {
  const { rooms, bookings, place } = house()

  place('2024-02-27', '2024-03-04')
  place('2024-03-30', '2024-04-03')

  assert.equal(occupancy(rooms, bookings.list(), '2024-02'), 3 / 58)
  assert.equal(occupancy(rooms, bookings.list(), '2024-03'), 5 / 62)
  assert.equal(occupancy(rooms, bookings.list(), '2024-04'), 2 / 60)
  assert.equal(occupancy(rooms, bookings.list(), '2024-05'), 0)
})

test('a stay longer than the month fills it', () => {
  const { bookings, place } = house()

  place('2024-01-15', '2024-04-10')

  assert.equal(occupancy([garden], bookings.list(), '2024-02'), 1)
  assert.equal(occupancy([garden], bookings.list(), '2024-03'), 1)
})

test('a cancelled stay does not count', () => {
  const { rooms, bookings, place } = house()

  place('2024-02-27', '2024-03-04')
  bookings.cancel('b1', '2024-01-02')

  assert.equal(occupancy(rooms, bookings.list(), '2024-03'), 0)
})
