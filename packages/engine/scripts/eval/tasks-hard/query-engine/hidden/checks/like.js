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

test('the whole string, minding the case', () => {
  assert.equal(value("'Garden' LIKE 'Gar%'"), true)
  assert.equal(value("'Garden' LIKE 'gar%'"), false)
  assert.equal(value("'Garden' LIKE 'ard'"), false)
  assert.equal(value("'Garden' LIKE '%ard%'"), true)
  assert.equal(value("'Garden' LIKE 'G_rd_n'"), true)
  assert.equal(value("'Garden' NOT LIKE 'G_n'"), true)
})

test('% can be nothing and _ cannot', () => {
  assert.equal(value("'' LIKE '%'"), true)
  assert.equal(value("'' LIKE '_'"), false)
  assert.equal(value("'ab' LIKE 'a%b'"), true)
})

test('everything else stands for itself', () => {
  assert.equal(value("'a.c' LIKE 'a.c'"), true)
  assert.equal(value("'abc' LIKE 'a.c'"), false)
  assert.equal(value("'(x)*[y]$' LIKE '(x)*[y]$'"), true)
  assert.equal(value("'a\\b' LIKE 'a\\b'"), true)
  assert.equal(value("'a|b' LIKE 'a'"), false)
})

test('both wildcards take a new line', () => {
  assert.equal(value("'one\ntwo' LIKE 'one%two'"), true)
  assert.equal(value("'one\ntwo' LIKE 'one_two'"), true)
})
