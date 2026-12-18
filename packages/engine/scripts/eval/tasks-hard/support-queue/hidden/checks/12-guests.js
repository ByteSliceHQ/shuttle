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

test('capitals and spaces make no difference', () => {
  const guests = createGuests()
  const first = guests.findOrAdd({ name: 'Ines', email: 'ines@example.com' })
  const second = guests.findOrAdd({ name: 'INES R', email: '  Ines@Example.com ' })

  assert.equal(second.id, first.id)
  assert.equal(second.name, 'Ines')
  assert.equal(guests.count(), 1)
  assert.equal(guests.find('INES@example.com').id, first.id)
  assert.equal(guests.find('someone@example.com'), null)
})

test('in either order, and on bookings', () => {
  const { guests, place } = house()

  const one = place('2024-05-06', '2024-05-07', { guest: { name: 'Odile', email: ' ODILE@example.com' } })
  const two = place('2024-05-07', '2024-05-08', { guest: { name: 'Odile', email: 'odile@example.com' } })

  assert.equal(one.guestId, two.guestId)
  assert.equal(guests.count(), 1)
})
