import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatCents, toCents } from '../src/money.js'
import { taxOn } from '../src/tax.js'

test('prices in data files become cents', () => {
  assert.equal(toCents('18.35'), 1835)
  assert.equal(toCents('12.5'), 1250)
  assert.equal(toCents('2.00'), 200)
})

test('cents are formatted for a person', () => {
  assert.equal(formatCents(123456), '$1,234.56')
  assert.equal(formatCents(-250), '-$2.50')
})

test('tax is rounded to the nearest cent', () => {
  assert.equal(taxOn(1999, 825), 165)
  assert.equal(taxOn(1000, 825), 83)
  assert.equal(taxOn(500, 0), 0)
})
