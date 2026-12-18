import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDb } from '../src/db.js'

test('reads back what was written', (t, done) => {
  const db = createDb()

  db.put('a', { n: 1 }, (error) => {
    assert.equal(error, null)

    db.get('a', (missing, row) => {
      assert.equal(missing, null)
      assert.deepEqual(row, { n: 1 })
      done()
    })
  })
})

test('a row that is not there is an error', (t, done) => {
  createDb().get('nope', (error) => {
    assert.equal(error.message, 'no row at nope')
    done()
  })
})

test('lists keys by prefix, in alphabetical order', (t, done) => {
  const db = createDb({ 'b:2': 1, 'a:1': 1, 'b:1': 1 })

  db.keys('b:', (error, keys) => {
    assert.equal(error, null)
    assert.deepEqual(keys, ['b:1', 'b:2'])
    done()
  })
})
