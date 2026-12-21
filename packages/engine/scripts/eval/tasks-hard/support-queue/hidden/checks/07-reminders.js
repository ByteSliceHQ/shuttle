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

import { sendReminders } from '../src/reminders.js'

test('once, however often the job runs', () => {
  const { bookings, place } = house()
  const sent = []
  const job = (today) => sendReminders(bookings, today, (booking) => sent.push(booking.id))

  place('2024-05-20', '2024-05-22')

  assert.deepEqual(job('2024-05-16'), [])
  assert.deepEqual(job('2024-05-17'), ['b1'])
  assert.deepEqual(job('2024-05-17'), [])
  assert.deepEqual(job('2024-05-18'), [])
  assert.deepEqual(sent, ['b1'])
  assert.equal(bookings.get('b1').reminded, true)
})

test('again for new dates when the booking is moved', () => {
  const { bookings, place } = house()
  const job = (today) => sendReminders(bookings, today, () => {})

  place('2024-05-20', '2024-05-22')
  job('2024-05-17')
  bookings.move('b1', { from: '2024-06-20', to: '2024-06-22' })

  assert.deepEqual(job('2024-05-18'), [])
  assert.deepEqual(job('2024-06-18'), ['b1'])
  assert.deepEqual(job('2024-06-18'), [])
})

test('what is handed out is still a copy', () => {
  const { bookings, place } = house()

  place('2024-05-20', '2024-05-22')
  bookings.list()[0].reminded = true
  bookings.get('b1').status = 'cancelled'

  assert.equal(bookings.get('b1').reminded, false)
  assert.equal(bookings.get('b1').status, 'booked')
})
