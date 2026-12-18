import assert from 'node:assert/strict'
import { test } from 'node:test'

import { query } from '../src/query.js'

const tables = {
  rooms: {
    columns: ['id', 'name', 'beds', 'floor'],
    rows: [
      { id: 1, name: 'Garden', beds: 2, floor: 0 },
      { id: 2, name: 'Attic', beds: 1, floor: 3 },
      { id: 3, name: 'Harbour', beds: 3, floor: null },
      { id: 4, name: 'Cellar', beds: 2 },
    ],
  },
  bookings: {
    columns: ['id', 'room', 'guest', 'nights', 'paid'],
    rows: [
      { id: 10, room: 2, guest: 'Ines', nights: 3, paid: 300 },
      { id: 11, room: 1, guest: 'Tomas', nights: 1, paid: null },
      { id: 12, room: 2, guest: 'Ines', nights: 2, paid: 180 },
      { id: 13, room: 9, guest: null, nights: 4, paid: 0 },
      { id: 14, room: null, guest: 'Odile', nights: 2, paid: 150 },
    ],
  },
  one: { columns: ['x'], rows: [{ x: 1 }] },
  empty: { columns: ['a', 'b'], rows: [] },
}

const run = (sql) => query(sql, tables)

/** One expression's value. */
const value = (expression) => run(`SELECT ${expression} AS v FROM one`)[0].v

test('aggregates leave NULL out', () => {
  assert.deepEqual(
    run(
      'SELECT COUNT(*) AS n, COUNT(paid) AS p, SUM(paid) AS s, AVG(paid) AS a, MIN(paid) AS lo, MAX(guest) AS hi, COUNT(DISTINCT guest) AS g FROM bookings',
    ),
    [{ n: 5, p: 4, s: 630, a: 157.5, lo: 0, hi: 'Tomas', g: 3 }],
  )
})

test('nothing to go on: one row without GROUP BY, none with it', () => {
  assert.deepEqual(run('SELECT COUNT(*) AS n, COUNT(a) AS c, SUM(a) AS s, MAX(a) AS m FROM empty'), [
    { n: 0, c: 0, s: null, m: null },
  ])
  assert.deepEqual(run('SELECT a, COUNT(*) AS n FROM empty GROUP BY a'), [])
  assert.deepEqual(run('SELECT SUM(paid) AS s FROM bookings WHERE paid IS NULL'), [{ s: null }])
})

test('NULLs are one group, and groups come in the order of their first rows', () => {
  assert.deepEqual(run('SELECT floor, COUNT(*) AS n FROM rooms GROUP BY floor'), [
    { floor: 0, n: 1 },
    { floor: 3, n: 1 },
    { floor: null, n: 2 },
  ])
})

test('a number and the same text are two groups', () => {
  const mixed = { t: { columns: ['k'], rows: [{ k: 1 }, { k: '1' }, { k: null }, { k: 'null' }] } }

  assert.equal(query('SELECT k, COUNT(*) AS n FROM t GROUP BY k', mixed).length, 4)
})

test('grouped expressions, and arithmetic on aggregates', () => {
  assert.deepEqual(
    run('SELECT nights * 2 AS d, SUM(paid) / COUNT(*) AS each FROM bookings GROUP BY nights * 2 ORDER BY d'),
    [
      { d: 2, each: null },
      { d: 4, each: 165 },
      { d: 6, each: 300 },
      { d: 8, each: 0 },
    ],
  )
  assert.deepEqual(run('SELECT beds + 1 AS more FROM rooms GROUP BY beds'), [
    { more: 3 },
    { more: 2 },
    { more: 4 },
  ])
})

test('a column is the same with and without its table', () => {
  assert.deepEqual(run('SELECT bookings.guest FROM bookings GROUP BY guest HAVING COUNT(*) > 1'), [
    { guest: 'Ines' },
  ])
})

test('HAVING, with and without GROUP BY', () => {
  assert.deepEqual(
    run('SELECT r.name, SUM(b.nights) AS n FROM rooms r JOIN bookings b ON b.room = r.id GROUP BY r.name HAVING SUM(b.nights) > 1'),
    [{ name: 'Attic', n: 5 }],
  )
  assert.deepEqual(run('SELECT COUNT(*) AS n FROM rooms HAVING COUNT(*) > 9'), [])
  assert.deepEqual(run('SELECT 1 AS here FROM rooms HAVING TRUE'), [{ here: 1 }])
})

test('ordering by an aggregate that is not selected', () => {
  assert.deepEqual(run('SELECT guest FROM bookings GROUP BY guest ORDER BY SUM(nights) DESC, guest'), [
    { guest: 'Ines' },
    { guest: null },
    { guest: 'Odile' },
    { guest: 'Tomas' },
  ])
})
