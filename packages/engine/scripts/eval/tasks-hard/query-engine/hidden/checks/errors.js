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

const refused = (sql, message) => assert.throws(() => run(sql), { message }, sql)

test('tables', () => {
  refused('SELECT a FROM nowhere', 'unknown table nowhere')
  refused('SELECT 1 AS n FROM rooms JOIN rooms ON TRUE', 'table rooms is there twice')
  refused('SELECT 1 AS n FROM rooms r JOIN bookings r ON TRUE', 'table r is there twice')
})

test('columns, rows or no rows', () => {
  refused('SELECT colour FROM rooms', 'unknown column colour')
  refused('SELECT r.colour FROM rooms r', 'unknown column r.colour')
  refused('SELECT rooms.id FROM rooms r', 'unknown column rooms.id')
  refused('SELECT c FROM empty', 'unknown column c')
  refused('SELECT a FROM empty WHERE c = 1', 'unknown column c')
  refused('SELECT a FROM empty ORDER BY c', 'unknown column c')
  refused('SELECT id FROM rooms r JOIN bookings b ON b.room = r.id', 'ambiguous column id')
})

test('a name given in SELECT is not a column', () => {
  refused('SELECT beds AS size FROM rooms WHERE size = 2', 'unknown column size')
  refused('SELECT beds AS size FROM rooms GROUP BY size', 'unknown column size')
})

test('columns that are not grouped', () => {
  refused('SELECT name, COUNT(*) AS n FROM rooms GROUP BY beds', 'column name is not grouped')
  refused('SELECT name, COUNT(*) AS n FROM rooms', 'column name is not grouped')
  refused('SELECT a, COUNT(*) AS n FROM empty', 'column a is not grouped')
  refused('SELECT beds FROM rooms GROUP BY beds HAVING r.name = 1', 'unknown column r.name')
  refused('SELECT beds FROM rooms GROUP BY beds ORDER BY rooms.name', 'column rooms.name is not grouped')
})

test('aggregates where they may not be', () => {
  refused('SELECT id FROM rooms WHERE sum(beds) > 1', 'SUM is not allowed here')
  refused('SELECT COUNT(*) AS n FROM rooms GROUP BY MAX(beds)', 'MAX is not allowed here')
  refused('SELECT SUM(COUNT(*)) AS n FROM rooms', 'COUNT is not allowed here')
  refused('SELECT 1 AS n FROM rooms r JOIN one ON AVG(x) = 1', 'AVG is not allowed here')
})

test('an expression with no name', () => {
  refused('SELECT beds + 1 FROM rooms', 'an expression needs a name')
  refused('SELECT COUNT(*) FROM rooms', 'an expression needs a name')
})

test('what cannot be read', () => {
  for (const sql of [
    '',
    'SELECT',
    'SELECT id',
    'SELECT id FROM',
    'SELECT id, FROM rooms',
    'SELECT *, id FROM rooms',
    'SELECT id FROM rooms WHERE',
    'SELECT id FROM rooms WHERE beds = 1 = 1',
    'SELECT id FROM rooms WHERE beds IN ()',
    "SELECT id FROM rooms WHERE name = 'open",
    'SELECT id FROM rooms LIMIT x',
    'SELECT id FROM rooms LIMIT 1.5',
    'SELECT id FROM rooms ORDER BY id WHERE id = 1',
    'SELECT id FROM rooms WHERE (id = 1',
    'SELECT id FROM rooms; SELECT id FROM rooms',
    'SELECT id FROM rooms WHERE id # 1',
  ]) {
    assert.throws(() => run(sql), { message: /^syntax error/ }, sql)
  }
})
