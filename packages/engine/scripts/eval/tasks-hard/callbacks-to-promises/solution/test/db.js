import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDb } from '../src/db.js'

test('reads back what was written', async () => {
  const db = createDb()

  await db.put('a', { n: 1 })

  assert.deepEqual(await db.get('a'), { n: 1 })
})

test('a row that is not there is an error', async () => {
  await assert.rejects(createDb().get('nope'), { message: 'no row at nope' })
})

test('lists keys by prefix, in alphabetical order', async () => {
  const db = createDb({ 'b:2': 1, 'a:1': 1, 'b:1': 1 })

  assert.deepEqual(await db.keys('b:'), ['b:1', 'b:2'])
})
