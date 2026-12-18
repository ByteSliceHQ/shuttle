import assert from 'node:assert/strict'
import { test } from 'node:test'

import { search } from '../src/query.js'
import { renderText } from '../src/render.js'
import { createStore } from '../src/store.js'

const tasks = [
  { id: 't1', title: 'Buy flour', tags: ['baking', 'shop'], due: '2024-03-09', done: true },
  { id: 't2', title: 'Call Marlow', tags: [], due: null, done: false },
  { id: 't3', title: 'Order flour sacks', tags: ['shop'], due: '2024-03-20', done: false },
]

test('the store keeps tasks in the order they were added', () => {
  const store = createStore(tasks)

  store.add({ id: 't4', title: 'Sweep', tags: [], due: null, done: false })

  assert.deepEqual(
    store.list().map((task) => task.id),
    ['t1', 't2', 't3', 't4'],
  )
  assert.equal(store.get('t2').title, 'Call Marlow')
  assert.equal(store.get('nope'), null)
})

test('completing a task marks it done', () => {
  const store = createStore(tasks)

  assert.equal(store.complete('t2'), true)
  assert.equal(store.get('t2').done, true)
  assert.equal(store.complete('nope'), false)
})

test('a search matches words in the title and whether a task is done', () => {
  assert.deepEqual(
    search(tasks, 'FLOUR').map((task) => task.id),
    ['t1', 't3'],
  )
  assert.deepEqual(
    search(tasks, 'flour is:open').map((task) => task.id),
    ['t3'],
  )
  assert.deepEqual(
    search(tasks, 'is:done').map((task) => task.id),
    ['t1'],
  )
  assert.equal(search(tasks, '').length, 3)
})

test('tasks are rendered as text', () => {
  assert.equal(
    renderText(tasks),
    [
      '[x] Buy flour (#baking #shop) due 2024-03-09',
      '[ ] Call Marlow',
      '[ ] Order flour sacks (#shop) due 2024-03-20',
    ].join('\n'),
  )
})
