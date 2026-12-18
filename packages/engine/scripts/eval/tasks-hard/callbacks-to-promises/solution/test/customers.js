import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getCustomer, renameCustomer } from '../src/customers.js'
import { seeded } from './fixtures.js'

test('finds a customer by id', async () => {
  assert.deepEqual(await getCustomer(seeded(), 'c1'), { id: 'c1', name: 'Larkspur Bakery' })
})

test('an unknown customer is an error', async () => {
  await assert.rejects(getCustomer(seeded(), 'c9'), { message: 'no customer c9' })
})

test('renames a customer, trimming the name', async () => {
  const db = seeded()

  assert.deepEqual(await renameCustomer(db, 'c2', '  Fairhaven Bikes '), {
    id: 'c2',
    name: 'Fairhaven Bikes',
  })
  assert.equal((await getCustomer(db, 'c2')).name, 'Fairhaven Bikes')
})

test('a customer cannot be renamed to nothing', async () => {
  await assert.rejects(renameCustomer(seeded(), 'c2', '   '), {
    message: 'a customer needs a name',
  })
})
