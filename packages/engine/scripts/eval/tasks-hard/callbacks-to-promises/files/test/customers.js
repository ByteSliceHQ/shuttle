import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getCustomer, renameCustomer } from '../src/customers.js'
import { seeded } from './fixtures.js'

test('finds a customer by id', (t, done) => {
  getCustomer(seeded(), 'c1', (error, customer) => {
    assert.equal(error, null)
    assert.deepEqual(customer, { id: 'c1', name: 'Larkspur Bakery' })
    done()
  })
})

test('an unknown customer is an error', (t, done) => {
  getCustomer(seeded(), 'c9', (error) => {
    assert.equal(error.message, 'no customer c9')
    done()
  })
})

test('renames a customer, trimming the name', (t, done) => {
  const db = seeded()

  renameCustomer(db, 'c2', '  Fairhaven Bikes ', (error, renamed) => {
    assert.equal(error, null)
    assert.deepEqual(renamed, { id: 'c2', name: 'Fairhaven Bikes' })

    getCustomer(db, 'c2', (missing, customer) => {
      assert.equal(missing, null)
      assert.equal(customer.name, 'Fairhaven Bikes')
      done()
    })
  })
})

test('a customer cannot be renamed to nothing', (t, done) => {
  renameCustomer(seeded(), 'c2', '   ', (error) => {
    assert.equal(error.message, 'a customer needs a name')
    done()
  })
})
