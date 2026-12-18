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

const ids = (sql) => run(sql).map((row) => row.id)

test('NULLs are last both ways', () => {
  assert.deepEqual(ids('SELECT id FROM rooms ORDER BY floor'), [1, 2, 3, 4])
  assert.deepEqual(ids('SELECT id FROM rooms ORDER BY floor DESC'), [2, 1, 3, 4])
})

test('several keys, and equal rows stay as they were', () => {
  assert.deepEqual(ids('SELECT id FROM rooms ORDER BY beds DESC, name'), [3, 4, 1, 2])
  assert.deepEqual(ids('SELECT id FROM rooms ORDER BY beds DESC'), [3, 1, 4, 2])
})

test('numbers are ordered as numbers, and false is before true', () => {
  const many = { t: { columns: ['n'], rows: [{ n: 10 }, { n: 9 }, { n: -1 }, { n: 100 }] } }

  assert.deepEqual(query('SELECT n FROM t ORDER BY n', many), [{ n: -1 }, { n: 9 }, { n: 10 }, { n: 100 }])
  assert.deepEqual(ids('SELECT id FROM rooms ORDER BY beds = 2, id'), [2, 3, 1, 4])
})

test('a name given in SELECT, before a column of the same name', () => {
  assert.deepEqual(run('SELECT id, -id AS beds FROM rooms ORDER BY beds LIMIT 2'), [
    { id: 4, beds: -4 },
    { id: 3, beds: -3 },
  ])
  assert.deepEqual(ids('SELECT id, beds * 10 AS score FROM rooms ORDER BY score + id DESC'), [3, 4, 1, 2])
  assert.deepEqual(ids('SELECT id FROM rooms ORDER BY name'), [2, 4, 1, 3])
})

test('DISTINCT keeps the first of each, with NULLs equal, before LIMIT', () => {
  assert.deepEqual(run('SELECT DISTINCT floor FROM rooms'), [{ floor: 0 }, { floor: 3 }, { floor: null }])
  assert.deepEqual(run('SELECT DISTINCT beds FROM rooms LIMIT 3'), [{ beds: 2 }, { beds: 1 }, { beds: 3 }])
  assert.deepEqual(run('SELECT DISTINCT beds FROM rooms ORDER BY beds DESC LIMIT 1 OFFSET 1'), [{ beds: 2 }])
})

test('LIMIT and OFFSET', () => {
  assert.deepEqual(ids('SELECT id FROM rooms LIMIT 2 OFFSET 1'), [2, 3])
  assert.deepEqual(ids('SELECT id FROM rooms LIMIT 0'), [])
  assert.deepEqual(ids('SELECT id FROM rooms LIMIT 9 OFFSET 9'), [])
})

test('nothing that was given is changed', () => {
  const before = structuredClone(tables)

  run('SELECT * FROM rooms ORDER BY name DESC')
  run('SELECT r.id FROM rooms r LEFT JOIN bookings b ON b.room = r.id ORDER BY b.nights')

  assert.deepEqual(tables, before)
})
