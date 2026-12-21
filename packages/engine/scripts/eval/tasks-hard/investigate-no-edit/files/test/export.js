import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entriesFor, exportMonth } from '../src/export.js'

const sales = [
  { id: 'b', at: '2024-03-15T11:05:31.000Z', cents: 2000 },
  { id: 'a', at: '2024-03-10T09:00:00.000Z', cents: 1500 },
  { id: 'c', at: '2024-04-03T09:00:00.000Z', cents: 900 },
  { id: 'z', at: '2024-02-11T09:00:00.000Z', cents: 700 },
]

test('keeps the month asked for, oldest first', () => {
  assert.deepEqual(
    entriesFor(sales, 2024, 3).map((entry) => entry.id),
    ['a', 'b'],
  )
})

test('totals the month', () => {
  const march = exportMonth(sales, 2024, 3)

  assert.equal(march.totalCents, 3500)
  assert.deepEqual(march.rows[0], { id: 'a', day: '2024-03-10', cents: 1500 })
})
