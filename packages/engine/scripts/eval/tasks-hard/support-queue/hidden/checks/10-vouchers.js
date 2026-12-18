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

const ten = { code: 'TEN', expires: '2024-01-31', percent: 10 }
const fifty = { code: 'FIFTY', expires: '2024-01-31', cents: 5000 }

test('valid on its last day and not after it', () => {
  const { place } = house()

  assert.equal(place('2024-05-06', '2024-05-07', { voucher: ten }, '2024-01-31').totalCents, 9000)
  assert.throws(() => place('2024-05-07', '2024-05-08', { voucher: ten }, '2024-02-01'), /expired/)
})

test('never below zero', () => {
  const { place } = house([{ ...garden, priceCents: 3000 }])

  assert.equal(place('2024-05-06', '2024-05-07', { voucher: fifty }).totalCents, 0)
  assert.equal(place('2024-05-07', '2024-05-09', { voucher: fifty }).totalCents, 1000)
})
