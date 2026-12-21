import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getCustomer, renameCustomer } from '../src/customers.js'
import { createDb } from '../src/db.js'
import { invoiceFor } from '../src/invoices.js'
import { ordersFor, placeOrder } from '../src/orders.js'
import { revenueByCustomer } from '../src/reports.js'

function seeded() {
  return createDb({
    'customer:c1': { id: 'c1', name: 'Larkspur Bakery' },
    'customer:c2': { id: 'c2', name: 'Fairhaven Cycles' },
    'customer:c3': { id: 'c3', name: 'Marlow Books' },
    'order:o1': {
      id: 'o1',
      customerId: 'c1',
      status: 'placed',
      items: [{ sku: 'flour-25kg', quantity: 2, unitCents: 1835 }],
    },
    'order:o2': {
      id: 'o2',
      customerId: 'c2',
      status: 'placed',
      items: [
        { sku: 'chain-oil', quantity: 6, unitCents: 745 },
        { sku: 'bell-brass', quantity: 1, unitCents: 1450 },
      ],
    },
    'order:o3': {
      id: 'o3',
      customerId: 'c1',
      status: 'placed',
      items: [{ sku: 'yeast-500g', quantity: 4, unitCents: 105 }],
    },
    'order:o4': {
      id: 'o4',
      customerId: 'c3',
      status: 'placed',
      items: [{ sku: 'bookmark', quantity: 2, unitCents: 2045 }],
    },
  })
}

const isPromise = (value) => value !== null && typeof value === 'object' && typeof value.then === 'function'

test('the done argument is gone from every function', () => {
  const db = createDb()

  assert.equal(db.get.length, 1)
  assert.equal(db.put.length, 2)
  assert.equal(db.keys.length, 1)
  assert.equal(getCustomer.length, 2)
  assert.equal(renameCustomer.length, 3)
  assert.equal(placeOrder.length, 2)
  assert.equal(ordersFor.length, 2)
  assert.equal(invoiceFor.length, 2)
  assert.equal(revenueByCustomer.length, 1)
})

test('the db answers with promises', async () => {
  const db = createDb({ 'b:2': 1, 'a:1': 1, 'b:1': 1 })
  const written = db.put('a', { n: 1 })

  assert.equal(isPromise(written), true)
  await written

  assert.deepEqual(await db.get('a'), { n: 1 })
  assert.deepEqual(await db.keys('b:'), ['b:1', 'b:2'])
  await assert.rejects(db.get('nope'), { message: 'no row at nope' })
})

test('the db still hands out copies, not its own rows', async () => {
  const db = createDb({ a: { n: 1 } })
  const row = await db.get('a')

  row.n = 2

  assert.deepEqual(await db.get('a'), { n: 1 })
})

test('customers', async () => {
  const db = seeded()

  assert.deepEqual(await getCustomer(db, 'c1'), { id: 'c1', name: 'Larkspur Bakery' })
  await assert.rejects(getCustomer(db, 'c9'), { message: 'no customer c9' })

  assert.deepEqual(await renameCustomer(db, 'c2', '  Fairhaven Bikes '), {
    id: 'c2',
    name: 'Fairhaven Bikes',
  })
  assert.equal((await getCustomer(db, 'c2')).name, 'Fairhaven Bikes')
})

test('a bad rename rejects: it does not throw where it is called', async () => {
  const db = seeded()
  let result

  assert.doesNotThrow(() => {
    result = renameCustomer(db, 'c2', '   ')
  })

  await assert.rejects(result, { message: 'a customer needs a name' })
  await assert.rejects(renameCustomer(db, 'c9', 'Someone'), { message: 'no customer c9' })
})

test('orders', async () => {
  const db = seeded()
  const order = { id: 'o5', customerId: 'c2', items: [{ sku: 'pump', quantity: 1, unitCents: 2300 }] }

  assert.deepEqual(await placeOrder(db, order), { ...order, status: 'placed' })

  assert.deepEqual(
    (await ordersFor(db, 'c2')).map((each) => each.id),
    ['o2', 'o5'],
  )
  assert.deepEqual(
    (await ordersFor(db, 'c1')).map((each) => each.id),
    ['o1', 'o3'],
  )
  assert.deepEqual(await ordersFor(db, 'c9'), [])
  assert.deepEqual(await ordersFor(createDb(), 'c1'), [])
})

test('a bad order rejects: it does not throw where it is called', async () => {
  const db = seeded()
  let result

  assert.doesNotThrow(() => {
    result = placeOrder(db, { id: 'o6', customerId: 'c1', items: [] })
  })

  await assert.rejects(result, { message: 'an order needs at least one item' })

  await assert.rejects(
    placeOrder(db, { id: 'o6', customerId: 'c9', items: [{ sku: 'x', quantity: 1, unitCents: 1 }] }),
    { message: 'no customer c9' },
  )
})

test('invoices', async () => {
  const db = seeded()

  assert.deepEqual(await invoiceFor(db, 'o2'), {
    orderId: 'o2',
    customer: 'Fairhaven Cycles',
    totalCents: 5920,
  })
  await assert.rejects(invoiceFor(db, 'o9'), { message: 'no order o9' })
})

test('an order whose customer has gone cannot be invoiced', async () => {
  const db = seeded()

  await db.put('order:o7', {
    id: 'o7',
    customerId: 'c9',
    status: 'placed',
    items: [{ sku: 'x', quantity: 1, unitCents: 1 }],
  })

  await assert.rejects(invoiceFor(db, 'o7'), { message: 'no customer c9' })
  await assert.rejects(revenueByCustomer(db), { message: 'no customer c9' })
})

test('revenue by customer, biggest first and by name where equal', async () => {
  assert.deepEqual(await revenueByCustomer(seeded()), [
    { customer: 'Fairhaven Cycles', totalCents: 5920 },
    { customer: 'Larkspur Bakery', totalCents: 4090 },
    { customer: 'Marlow Books', totalCents: 4090 },
  ])
  assert.deepEqual(await revenueByCustomer(createDb()), [])
})
