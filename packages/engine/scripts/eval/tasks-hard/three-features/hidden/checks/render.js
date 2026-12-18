import assert from 'node:assert/strict'
import { test } from 'node:test'

import { renderMarkdown, renderText } from '../src/render.js'

const HEAD = ['| Done | Title | Tags | Due |', '| --- | --- | --- | --- |']

test('a row per task under the two heading lines', () => {
  const table = renderMarkdown([
    { id: 't1', title: 'Buy flour', tags: ['baking', 'shop'], due: '2024-03-09', done: true },
    { id: 't3', title: 'Order flour sacks', tags: ['shop'], due: '2024-03-20', done: false },
  ])

  assert.equal(
    table,
    [
      ...HEAD,
      '| x | Buy flour | baking, shop | 2024-03-09 |',
      '|  | Order flour sacks | shop | 2024-03-20 |',
    ].join('\n'),
  )
})

test('an empty cell leaves two spaces between its bars', () => {
  const table = renderMarkdown([
    { id: 't2', title: 'Call Marlow', tags: [], due: null, done: false },
  ])

  assert.equal(table, [...HEAD, '|  | Call Marlow |  |  |'].join('\n'))
})

test('a bar in a title is escaped', () => {
  const table = renderMarkdown([
    { id: 't5', title: 'Fix a | b | c', tags: [], due: null, done: true },
  ])

  assert.equal(table.split('\n')[2], '| x | Fix a \\| b \\| c |  |  |')
})

test('no tasks is the heading alone, with no newline at the end', () => {
  assert.equal(renderMarkdown([]), HEAD.join('\n'))
})

test('the text rendering is as it was', () => {
  assert.equal(
    renderText([{ id: 't1', title: 'Buy flour', tags: ['shop'], due: null, done: true }]),
    '[x] Buy flour (#shop)',
  )
})
