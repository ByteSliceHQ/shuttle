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

import { renderInvoice } from '../src/invoice.js'

test('a moved booking has the price of its new dates', () => {
  const { bookings, place } = house()

  assert.equal(place('2024-05-06', '2024-05-07', { guests: 3 }).totalCents, 11500)
  assert.equal(bookings.move('b1', { from: '2024-05-10', to: '2024-05-13' }).totalCents, 38500)
  assert.match(renderInvoice(bookings.get('b1'), garden), /Total \$385\.00$/)
  assert.equal(bookings.cancel('b1', '2024-01-02'), 38500)
})

test('it keeps its voucher, judged by the day it was booked', () => {
  const { bookings, place } = house()
  const voucher = { code: 'TEN', expires: '2024-01-31', percent: 10 }

  place('2024-05-06', '2024-05-07', { voucher }, '2024-01-31')

  const moved = bookings.move('b1', { from: '2024-05-06', to: '2024-05-08' })

  assert.equal(moved.totalCents, 18000)
  assert.deepEqual(moved.voucher, voucher)
  assert.equal(moved.madeOn, '2024-01-31')
})
