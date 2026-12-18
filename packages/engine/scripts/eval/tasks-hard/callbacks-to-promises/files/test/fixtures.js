import { createDb } from '../src/db.js'

/** A db with two customers and three orders, for the tests. */
export function seeded() {
  return createDb({
    'customer:c1': { id: 'c1', name: 'Larkspur Bakery' },
    'customer:c2': { id: 'c2', name: 'Fairhaven Cycles' },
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
  })
}
