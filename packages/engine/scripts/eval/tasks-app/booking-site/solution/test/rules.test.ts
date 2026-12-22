import { expect, test } from 'bun:test'

import { freeByHour, isDate, totalCents } from '../src/rules'

test('three hours or more is 15% off', () => {
  expect(totalCents(3800, 2, 1)).toBe(7600)
  expect(totalCents(3800, 3, 1)).toBe(9690)
})

test('a rental takes boats only in its own hours', () => {
  const free = freeByHour(8, [{ startHour: 10, hours: 2, quantity: 3 }])

  expect([free[9], free[10], free[11], free[12]]).toEqual([8, 5, 5, 8])
})

test('a date has to be one', () => {
  expect(isDate('2031-02-28')).toBe(true)
  expect(isDate('2031-02-30')).toBe(false)
})
