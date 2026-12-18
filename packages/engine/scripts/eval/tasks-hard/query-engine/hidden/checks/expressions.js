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

test('arithmetic groups from the left, with * and / first', () => {
  assert.equal(value('2 + 3 * 4'), 14)
  assert.equal(value('10 - 4 - 3'), 3)
  assert.equal(value('24 / 4 / 2'), 3)
  assert.equal(value('(2 + 3) * 4'), 20)
  assert.equal(value('-2 * -3'), 6)
  assert.equal(value('5 - -2'), 7)
  assert.equal(value('5-2'), 3)
  assert.equal(value('0.5 + 1'), 1.5)
  assert.equal(value('-(1 + 2)'), -3)
})

test('dividing by zero gives NULL', () => {
  assert.equal(value('1 / 0'), null)
  assert.equal(value('0 / 0'), null)
})

test('NOT is looser than a comparison, AND is tighter than OR', () => {
  assert.equal(value('NOT 1 = 2'), true)
  assert.equal(value('NOT TRUE AND FALSE'), false)
  assert.equal(value('TRUE OR TRUE AND FALSE'), true)
  assert.equal(value('(TRUE OR TRUE) AND FALSE'), false)
  assert.equal(value('NOT NOT TRUE'), true)
  assert.equal(value('1 + 1 = 2 AND 2 * 2 <> 5'), true)
})

test('BETWEEN takes its own AND', () => {
  assert.equal(value('2 BETWEEN 1 AND 3 AND 1 = 1'), true)
  assert.equal(value('1 BETWEEN 1 AND 1 + 0'), true)
  assert.equal(value('4 NOT BETWEEN 1 AND 3 OR FALSE'), true)
})

test('IN, and NOT IN', () => {
  assert.equal(value("'b' IN ('a', 'b')"), true)
  assert.equal(value('3 NOT IN (1, 1 + 1)'), true)
  assert.equal(value('x IN (x)'), true)
})

test('strings, with a quote inside and keywords that are only text', () => {
  assert.equal(value("'it''s'"), "it's")
  assert.equal(value("''"), '')
  assert.equal(value("'SELECT  from'"), 'SELECT  from')
  assert.equal(value("'a' < 'b'"), true)
})

test('keywords in any case, names exactly', () => {
  assert.deepEqual(run('sElEcT name aS Name FrOm rooms wHeRe beds bEtWeEn 3 aNd 9'), [
    { Name: 'Harbour' },
  ])
  assert.throws(() => run('SELECT Name FROM rooms'), { message: 'unknown column Name' })
})

test('names that begin with a keyword', () => {
  const some = { orders: { columns: ['order_no', 'android', 'isle'], rows: [{ order_no: 1, android: 2, isle: 3 }] } }

  assert.deepEqual(query('SELECT order_no, android, isle FROM orders', some), [
    { order_no: 1, android: 2, isle: 3 },
  ])
})
