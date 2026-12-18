import assert from 'node:assert/strict'
import { test } from 'node:test'

import { invoiceTotals, lineAmounts } from '../src/invoice.js'
import { loadInvoices } from '../src/load.js'
import { buildStatement } from '../src/statement.js'
import { taxOn } from '../src/tax.js'

const march = await loadInvoices(new URL('../data/larkspur-march.json', import.meta.url))

const sum = (numbers) => numbers.reduce((total, number) => total + number, 0)

/** What docs/money.md says a statement's figures are, worked out from the invoices alone. */
function expected(customer, invoices) {
  const mine = invoices.filter((invoice) => invoice.customer === customer)
  const totals = mine.map((invoice) => invoiceTotals(invoice))

  return {
    net: sum(totals.map((each) => each.net)),
    tax: sum(totals.map((each) => each.tax)),
    gross: sum(totals.map((each) => each.gross)),
    taxAt: (rate) =>
      sum(
        mine.flatMap((invoice) =>
          invoice.lines
            .filter((line) => line.taxBasisPoints === rate)
            .map((line) => lineAmounts(line).tax),
        ),
      ),
  }
}

test('halves round away from zero, either side of it', () => {
  assert.equal(taxOn(200, 825), 17)
  assert.equal(taxOn(-200, 825), -17)
  assert.equal(taxOn(1000, 825), 83)
  assert.equal(taxOn(-1000, 825), -83)
  assert.equal(taxOn(-1999, 825), -165)
})

test('a credit in full cancels the invoice it reverses', () => {
  const invoice = march.find((each) => each.number === 'INV-1043')
  const credit = march.find((each) => each.number === 'INV-1044')

  assert.equal(invoiceTotals(invoice).gross, 331)
  assert.equal(invoiceTotals(invoice).gross + invoiceTotals(credit).gross, 0)
  assert.equal(invoiceTotals(invoice).tax + invoiceTotals(credit).tax, 0)
})

test("Larkspur Bakery's March statement is the sum of its invoices", () => {
  const statement = buildStatement('Larkspur Bakery', march)
  const want = expected('Larkspur Bakery', march)

  assert.deepEqual(statement.invoices, ['INV-1041', 'INV-1042', 'INV-1043', 'INV-1044', 'INV-1047'])
  assert.equal(statement.net, 13_940)
  assert.equal(statement.net, want.net)
  assert.equal(statement.tax, 835)
  assert.equal(statement.tax, want.tax)
  assert.equal(statement.gross, 14_775)
  assert.equal(statement.gross, want.gross)
})

test('its tax by rate is the tax of its lines at that rate', () => {
  const statement = buildStatement('Larkspur Bakery', march)
  const want = expected('Larkspur Bakery', march)

  assert.equal(statement.taxByRate[825], 693)
  assert.equal(statement.taxByRate[825], want.taxAt(825))
  assert.equal(statement.taxByRate[450], 142)
  assert.equal(sum(Object.values(statement.taxByRate)), statement.tax)
})

test('a statement of many small lines does not drift from its invoices', () => {
  const invoices = Array.from({ length: 12 }, (_, index) => ({
    number: `INV-${index + 1}`,
    customer: 'Marlow Books',
    date: '2024-02-01',
    lines: [
      { quantity: 1, unitCents: 105, taxBasisPoints: 825 },
      { quantity: 1, unitCents: 115, taxBasisPoints: 450 },
    ],
  }))

  const statement = buildStatement('Marlow Books', invoices)
  const want = expected('Marlow Books', invoices)

  assert.equal(statement.tax, 12 * 9 + 12 * 5)
  assert.equal(statement.gross, want.gross)
  assert.equal(statement.taxByRate[825], 108)
  assert.equal(statement.taxByRate[450], 60)
})
