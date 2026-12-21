import assert from 'node:assert/strict'
import { test } from 'node:test'

import { invoiceFor } from '../src/invoices.js'
import { ordersFor, placeOrder } from '../src/orders.js'
import { revenueByCustomer } from '../src/reports.js'
import { seeded } from './fixtures.js'

test('places an order for a known customer', (t, done) => {
  const db = seeded()
  const order = { id: 'o4', customerId: 'c2', items: [{ sku: 'pump', quantity: 1, unitCents: 2300 }] }

  placeOrder(db, order, (error, stored) => {
    assert.equal(error, null)
    assert.deepEqual(stored, { ...order, status: 'placed' })

    ordersFor(db, 'c2', (failed, orders) => {
      assert.equal(failed, null)
      assert.deepEqual(
        orders.map((each) => each.id),
        ['o2', 'o4'],
      )
      done()
    })
  })
})

test('an order needs items and a customer', (t, done) => {
  const db = seeded()

  placeOrder(db, { id: 'o5', customerId: 'c1', items: [] }, (error) => {
    assert.equal(error.message, 'an order needs at least one item')

    const order = { id: 'o5', customerId: 'c9', items: [{ sku: 'x', quantity: 1, unitCents: 1 }] }

    placeOrder(db, order, (unknown) => {
      assert.equal(unknown.message, 'no customer c9')
      done()
    })
  })
})

test("lists a customer's orders in order of their ids", (t, done) => {
  ordersFor(seeded(), 'c1', (error, orders) => {
    assert.equal(error, null)
    assert.deepEqual(
      orders.map((each) => each.id),
      ['o1', 'o3'],
    )
    done()
  })
})

test('invoices an order', (t, done) => {
  invoiceFor(seeded(), 'o2', (error, invoice) => {
    assert.equal(error, null)
    assert.deepEqual(invoice, { orderId: 'o2', customer: 'Fairhaven Cycles', totalCents: 5920 })
    done()
  })
})

test('an unknown order cannot be invoiced', (t, done) => {
  invoiceFor(seeded(), 'o9', (error) => {
    assert.equal(error.message, 'no order o9')
    done()
  })
})

test('reports revenue by customer, biggest first', (t, done) => {
  revenueByCustomer(seeded(), (error, rows) => {
    assert.equal(error, null)
    assert.deepEqual(rows, [
      { customer: 'Fairhaven Cycles', totalCents: 5920 },
      { customer: 'Larkspur Bakery', totalCents: 4090 },
    ])
    done()
  })
})
