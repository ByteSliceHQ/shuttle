import { expect, test } from 'bun:test'

import { tail } from './run'

test('a failed command is reported by what went wrong, not by its stack trace', () => {
  const output = [
    '✖ failing tests:',
    '',
    'test at checks/order.js:54:1',
    '✖ a name given in SELECT (1.23ms)',
    '  Error: unknown column score',
    ...Array.from(
      { length: 12 },
      (_, line) => `      at run (file:///demo/src/query.js:${line}:10)`,
    ),
    '      at node:internal/test_runner/test:1432:25 {',
    '',
  ].join('\n')

  expect(tail(output)).toBe(
    '✖ failing tests: test at checks/order.js:54:1 ✖ a name given in SELECT (1.23ms) Error: unknown column score',
  )
})

test('a long one keeps its end', () => {
  expect(tail(`${'a'.repeat(500)} the end`)).toMatch(/^…a+ the end$/)
  expect(tail(`${'a'.repeat(500)} the end`)).toHaveLength(241)
})
