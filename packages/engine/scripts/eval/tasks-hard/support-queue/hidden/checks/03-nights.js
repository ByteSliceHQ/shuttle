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

import { addDays, daysBetween, nightsOf, weekdayOf } from '../src/dates.js'
import { priceStay } from '../src/pricing.js'

test('nights across a change of the clocks', () => {
  assert.equal(daysBetween('2024-03-08', '2024-03-12'), 4)
  assert.equal(daysBetween('2024-11-01', '2024-11-05'), 4)
  assert.equal(daysBetween('2024-03-12', '2024-03-08'), -4)
  assert.equal(daysBetween('2024-09-27', '2024-10-01'), 4)
  assert.deepEqual(nightsOf('2024-03-08', '2024-03-12'), [
    '2024-03-08',
    '2024-03-09',
    '2024-03-10',
    '2024-03-11',
  ])
  assert.equal(addDays('2024-03-10', 1), '2024-03-11')
  assert.equal(weekdayOf('2024-03-10'), 0)
})

test('every night of a year, forward and back', () => {
  let day = '2024-01-01'

  for (let count = 0; count <= 366; count += 1) {
    assert.equal(daysBetween('2024-01-01', day), count)
    assert.equal(daysBetween(day, '2024-01-01') + count, 0)
    day = addDays(day, 1)
  }
})

test('the price of that stay', () => {
  // Friday, Saturday, Sunday, Monday.
  assert.equal(priceStay(garden, { from: '2024-03-08', to: '2024-03-12', guests: 1 }), 44000)
})
