import assert from 'node:assert/strict'
import { test } from 'node:test'

import { renderStatement } from '../src/render.js'
import { buildStatement } from '../src/statement.js'

const invoices = [
  {
    number: 'INV-1',
    customer: 'Marlow Books',
    date: '2024-01-08',
    lines: [{ quantity: 1, unitCents: 1000, taxBasisPoints: 825 }],
  },
  {
    number: 'INV-2',
    customer: 'Fairhaven Cycles',
    date: '2024-01-09',
    lines: [{ quantity: 1, unitCents: 5000, taxBasisPoints: 825 }],
  },
]

test('a statement covers only the customer asked for', () => {
  const statement = buildStatement('Marlow Books', invoices)

  assert.deepEqual(statement.invoices, ['INV-1'])
  assert.equal(statement.net, 1000)
  assert.equal(statement.tax, 83)
  assert.equal(statement.gross, 1083)
  assert.deepEqual(statement.taxByRate, { 825: 83 })
})

test('a statement is rendered with a line per invoice and the totals', () => {
  const text = renderStatement(buildStatement('Marlow Books', invoices), invoices)

  assert.match(text, /^Statement for Marlow Books\n/)
  assert.match(text, /INV-1 {2}2024-01-08 +\$10\.83/)
  assert.match(text, /Tax at 8\.25% +\$0\.83/)
  assert.match(text, /Total due +\$10\.83$/)
})
