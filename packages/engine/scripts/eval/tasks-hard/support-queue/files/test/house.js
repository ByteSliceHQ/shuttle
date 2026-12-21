import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBookings } from '../src/bookings.js'
import { exportBookings, importBookings } from '../src/csv.js'
import { addDays, daysBetween, nightsOf, weekdayOf } from '../src/dates.js'
import { createGuests } from '../src/guests.js'
import { renderInvoice } from '../src/invoice.js'
import { occupancy } from '../src/occupancy.js'
import { priceStay } from '../src/pricing.js'
import { sendReminders } from '../src/reminders.js'
import { searchRooms } from '../src/search.js'

const garden = { id: 'r1', name: 'Garden', sleeps: 3, includedGuests: 2, priceCents: 10000, extraGuestCents: 1500 }
const attic = { id: 'r2', name: 'Attic', sleeps: 2, includedGuests: 2, priceCents: 12000, extraGuestCents: 1500 }
const ines = { name: 'Ines', email: 'ines@example.com' }

function house() {
  const guests = createGuests()

  return { guests, bookings: createBookings({ rooms: [garden, attic], guests }) }
}

test('days', () => {
  assert.equal(addDays('2024-02-28', 2), '2024-03-01')
  assert.equal(daysBetween('2024-05-01', '2024-05-04'), 3)
  assert.deepEqual(nightsOf('2024-05-01', '2024-05-03'), ['2024-05-01', '2024-05-02'])
  assert.equal(weekdayOf('2024-05-03'), 5)
})

test('a stay costs more at the weekend, and more with extra guests', () => {
  assert.equal(priceStay(garden, { from: '2024-05-01', to: '2024-05-03', guests: 2 }), 20000)
  assert.equal(priceStay(garden, { from: '2024-05-02', to: '2024-05-04', guests: 2 }), 22000)
  assert.equal(priceStay(garden, { from: '2024-05-01', to: '2024-05-03', guests: 3 }), 23000)
})

test('a room is booked once for a night, and can be left and taken on one day', () => {
  const { bookings } = house()

  bookings.place({ roomId: 'r1', guest: ines, from: '2024-05-01', to: '2024-05-03' }, '2024-04-01')

  assert.throws(
    () => bookings.place({ roomId: 'r1', guest: ines, from: '2024-05-02', to: '2024-05-04' }, '2024-04-01'),
    /room r1 is taken/,
  )

  const next = bookings.place({ roomId: 'r1', guest: ines, from: '2024-05-03', to: '2024-05-04' }, '2024-04-01')

  assert.equal(next.id, 'b2')
})

test('a booking is moved, and cancelled with a refund', () => {
  const { bookings } = house()

  bookings.place({ roomId: 'r1', guest: ines, from: '2024-05-01', to: '2024-05-03' }, '2024-04-01')

  assert.equal(bookings.move('b1', { from: '2024-05-07', to: '2024-05-09' }).from, '2024-05-07')
  assert.equal(bookings.cancel('b1', '2024-04-10'), 20000)
  assert.throws(() => bookings.move('b1', { from: '2024-05-14', to: '2024-05-15' }), /is cancelled/)
})

test('reminders go to the bookings that are near', () => {
  const { bookings } = house()
  const sent = []

  bookings.place({ roomId: 'r1', guest: ines, from: '2024-05-01', to: '2024-05-03' }, '2024-04-01')
  bookings.place({ roomId: 'r2', guest: ines, from: '2024-05-10', to: '2024-05-12' }, '2024-04-01')

  assert.deepEqual(sendReminders(bookings, '2024-04-28', (each) => sent.push(each.id)), ['b1'])
  assert.deepEqual(sent, ['b1'])
})

test('occupancy, search, export and invoice', () => {
  const { bookings } = house()

  bookings.place({ roomId: 'r1', guest: ines, from: '2024-05-06', to: '2024-05-09', note: 'late, after 9' }, '2024-04-01')

  assert.equal(occupancy([garden, attic], bookings.list(), '2024-05'), 3 / 62)
  assert.deepEqual(
    searchRooms([garden, attic], bookings.list(), { from: '2024-05-07', to: '2024-05-08', guests: 1 }),
    [{ id: 'r2', name: 'Attic', totalCents: 12000 }],
  )
  assert.equal(importBookings(exportBookings(bookings.list()))[0].note, 'late, after 9')
  assert.match(renderInvoice(bookings.get('b1'), garden), /Total \$300\.00$/)
})
