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

test('JOIN keeps the pairs, in the order of the left and then the right', () => {
  assert.deepEqual(
    run('SELECT r.name, b.id FROM rooms r JOIN bookings b ON b.room = r.id'),
    [
      { name: 'Garden', id: 11 },
      { name: 'Attic', id: 10 },
      { name: 'Attic', id: 12 },
    ],
  )
  assert.equal(run('SELECT r.name FROM rooms r INNER JOIN bookings ON room = r.id').length, 3)
})

test('LEFT JOIN keeps what found no partner, with nulls', () => {
  assert.deepEqual(run('SELECT name, guest FROM rooms r LEFT JOIN bookings b ON b.room = r.id'), [
    { name: 'Garden', guest: 'Tomas' },
    { name: 'Attic', guest: 'Ines' },
    { name: 'Attic', guest: 'Ines' },
    { name: 'Harbour', guest: null },
    { name: 'Cellar', guest: null },
  ])
})

test('a condition in ON is not a condition in WHERE', () => {
  assert.deepEqual(
    run('SELECT name, b.id FROM rooms r LEFT JOIN bookings b ON b.room = r.id AND b.nights > 2'),
    [
      { name: 'Garden', id: null },
      { name: 'Attic', id: 10 },
      { name: 'Harbour', id: null },
      { name: 'Cellar', id: null },
    ],
  )
  assert.deepEqual(
    run('SELECT name FROM rooms r LEFT JOIN bookings b ON b.room = r.id WHERE b.id IS NULL'),
    [{ name: 'Harbour' }, { name: 'Cellar' }],
  )
})

test('a LEFT JOIN to an empty table', () => {
  assert.deepEqual(run('SELECT x, a FROM one LEFT JOIN empty ON a = x'), [{ x: 1, a: null }])
  assert.deepEqual(run('SELECT x, a FROM one JOIN empty ON TRUE'), [])
})

test('* takes the first of two columns with the same name', () => {
  assert.deepEqual(run('SELECT * FROM rooms r LEFT JOIN bookings b ON b.room = r.id WHERE r.id = 3'), [
    { id: 3, name: 'Harbour', beds: 3, floor: null, room: null, guest: null, nights: null, paid: null },
  ])
  assert.deepEqual(Object.keys(run('SELECT * FROM rooms')[3]), ['id', 'name', 'beds', 'floor'])
})

test('a table joined to itself, and joins of both kinds together', () => {
  assert.deepEqual(
    run('SELECT a.name AS a, b.name AS b FROM rooms a JOIN rooms b ON a.beds = b.beds AND a.id < b.id'),
    [{ a: 'Garden', b: 'Cellar' }],
  )
  assert.deepEqual(
    run(
      'SELECT g.id, r.name, o.x FROM bookings g LEFT JOIN rooms r ON r.id = g.room JOIN one o ON r.id = o.x OR r.id IS NULL',
    ),
    [
      { id: 11, name: 'Garden', x: 1 },
      { id: 13, name: null, x: 1 },
      { id: 14, name: null, x: 1 },
    ],
  )
})
