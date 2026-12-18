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

test('arithmetic and comparisons with NULL give NULL', () => {
  for (const text of ['1 + NULL', 'NULL * 0', '-NULL', 'NULL / 0', 'NULL = NULL', 'NULL <> 1', '1 < NULL']) {
    assert.equal(value(text), null, text)
  }
})

test('AND, OR and NOT when something is not known', () => {
  assert.equal(value('NULL AND FALSE'), false)
  assert.equal(value('FALSE AND NULL'), false)
  assert.equal(value('NULL AND TRUE'), null)
  assert.equal(value('NULL OR TRUE'), true)
  assert.equal(value('TRUE OR NULL'), true)
  assert.equal(value('NULL OR FALSE'), null)
  assert.equal(value('NOT NULL'), null)
})

test('IN with a NULL', () => {
  assert.equal(value('1 IN (1, NULL)'), true)
  assert.equal(value('2 IN (1, NULL)'), null)
  assert.equal(value('2 NOT IN (1, NULL)'), null)
  assert.equal(value('1 NOT IN (1, NULL)'), false)
  assert.equal(value('NULL IN (1)'), null)
})

test('BETWEEN with a NULL is the two comparisons', () => {
  assert.equal(value('5 BETWEEN NULL AND 3'), false)
  assert.equal(value('2 BETWEEN NULL AND 3'), null)
  assert.equal(value('5 NOT BETWEEN NULL AND 3'), true)
})

test('LIKE with a NULL', () => {
  assert.equal(value("NULL LIKE '%'"), null)
  assert.equal(value("'a' NOT LIKE NULL"), null)
})

test('IS NULL always answers', () => {
  assert.equal(value('NULL IS NULL'), true)
  assert.equal(value('1 IS NOT NULL'), true)
  assert.equal(value('(NULL = 1) IS NULL'), true)
})

test('WHERE keeps only what is true, and a field left out is null', () => {
  assert.deepEqual(run('SELECT id FROM rooms WHERE floor <> 3'), [{ id: 1 }])
  assert.deepEqual(run('SELECT id FROM rooms WHERE NOT floor = 3'), [{ id: 1 }])
  assert.deepEqual(run('SELECT id, floor FROM rooms WHERE floor IS NULL'), [
    { id: 3, floor: null },
    { id: 4, floor: null },
  ])
})
