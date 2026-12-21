import assert from 'node:assert/strict'
import { test } from 'node:test'

import { invoiceTotals, lineAmounts } from '../src/invoice.js'

test('a line has its net, tax and gross', () => {
  assert.deepEqual(lineAmounts({ quantity: 2, unitCents: 1000, taxBasisPoints: 825 }), {
    net: 2000,
    tax: 165,
    gross: 2165,
  })
})

test('an invoice is the sum of its lines', () => {
  const invoice = {
    number: 'INV-1',
    lines: [
      { quantity: 2, unitCents: 1000, taxBasisPoints: 825 },
      { quantity: 1, unitCents: 1200, taxBasisPoints: 0 },
    ],
  }

  assert.deepEqual(invoiceTotals(invoice), { net: 3200, tax: 165, gross: 3365 })
})
