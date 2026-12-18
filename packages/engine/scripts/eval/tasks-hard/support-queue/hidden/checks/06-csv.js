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

import { exportBookings, importBookings } from '../src/csv.js'

const NOTES = [
  'late, after 9',
  'two lines:\nthe second',
  'calls it "the good room"',
  '"',
  '""',
  ' spaces at both ends ',
  'a blank line\n\nin the middle',
  '\n',
  'ends with a comma,',
  ',",\n",',
  'from another computer\r\nsecond line',
  '',
]

const rows = NOTES.map((note, at) => ({
  id: `b${at + 1}`,
  roomId: 'r1',
  guestId: 'g1',
  from: '2024-05-06',
  to: '2024-05-09',
  note,
}))

test('what is exported can be imported and is the same', () => {
  assert.deepEqual(importBookings(exportBookings(rows)), rows)

  for (const row of rows) {
    assert.deepEqual(importBookings(exportBookings([row])), [row])
  }
})

test('as a spreadsheet reads it', () => {
  assert.equal(
    exportBookings(rows.slice(0, 3)),
    [
      'id,roomId,guestId,from,to,note\n',
      'b1,r1,g1,2024-05-06,2024-05-09,"late, after 9"\n',
      'b2,r1,g1,2024-05-06,2024-05-09,"two lines:\nthe second"\n',
      'b3,r1,g1,2024-05-06,2024-05-09,"calls it ""the good room"""\n',
    ].join(''),
  )
})

test('nothing to export', () => {
  assert.deepEqual(importBookings(exportBookings([])), [])
})
