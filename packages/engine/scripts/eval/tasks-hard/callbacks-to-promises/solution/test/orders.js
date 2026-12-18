import assert from 'node:assert/strict'
import { test } from 'node:test'

import { invoiceFor } from '../src/invoices.js'
import { ordersFor, placeOrder } from '../src/orders.js'
import { revenueByCustomer } from '../src/reports.js'
import { seeded } from './fixtures.js'

test('places an order for a known customer', async () => {
  const db = seeded()
  const order = { id: 'o4', customerId: 'c2', items: [{ sku: 'pump', quantity: 1, unitCents: 2300 }] }

  assert.deepEqual(await placeOrder(db, order), { ...order, status: 'placed' })
  assert.deepEqual(
    (await ordersFor(db, 'c2')).map((each) => each.id),
    ['o2', 'o4'],
  )
})

test('an order needs items and a customer', async () => {
  const db = seeded()

  await assert.rejects(placeOrder(db, { id: 'o5', customerId: 'c1', items: [] }), {
    message: 'an order needs at least one item',
  })

  await assert.rejects(
    placeOrder(db, { id: 'o5', customerId: 'c9', items: [{ sku: 'x', quantity: 1, unitCents: 1 }] }),
    { message: 'no customer c9' },
  )
})

test("lists a customer's orders in order of their ids", async () => {
  assert.deepEqual(
    (await ordersFor(seeded(), 'c1')).map((each) => each.id),
    ['o1', 'o3'],
  )
})

test('invoices an order', async () => {
  assert.deepEqual(await invoiceFor(seeded(), 'o2'), {
    orderId: 'o2',
    customer: 'Fairhaven Cycles',
    totalCents: 5920,
  })
})

test('an unknown order cannot be invoiced', async () => {
  await assert.rejects(invoiceFor(seeded(), 'o9'), { message: 'no order o9' })
})

test('reports revenue by customer, biggest first', async () => {
  assert.deepEqual(await revenueByCustomer(seeded()), [
    { customer: 'Fairhaven Cycles', totalCents: 5920 },
    { customer: 'Larkspur Bakery', totalCents: 4090 },
  ])
})
