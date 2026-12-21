import assert from 'node:assert/strict'
import { test } from 'node:test'

import { query } from '../src/query.js'

const tables = {
  rooms: {
    columns: ['id', 'name', 'beds'],
    rows: [
      { id: 1, name: 'Garden', beds: 2 },
      { id: 2, name: 'Attic', beds: 1 },
      { id: 3, name: 'Harbour', beds: 3 },
    ],
  },
}

test('selects, filters and orders', () => {
  assert.deepEqual(query('SELECT name FROM rooms WHERE beds >= 2 ORDER BY name DESC', tables), [
    { name: 'Harbour' },
    { name: 'Garden' },
  ])
})

test('counts', () => {
  assert.deepEqual(query('select count(*) as n from rooms', tables), [{ n: 3 }])
})
