import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createStore } from '../src/store.js'

const tasks = [
  { id: 't1', title: 'Buy flour', tags: ['baking', 'shop'], due: '2024-03-09', done: true },
  { id: 't2', title: 'Call Marlow', tags: [], due: null, done: false },
  { id: 't3', title: 'Order flour sacks', tags: ['shop'], due: '2024-03-20', done: false },
]

const ids = (list) => list.map((task) => task.id)

test('an archived task leaves the list and can still be read', () => {
  const store = createStore(tasks)

  assert.equal(store.archive('t2'), true)
  assert.deepEqual(ids(store.list()), ['t1', 't3'])
  assert.equal(store.get('t2').title, 'Call Marlow')
})

test('list({ archived: true }) is only the archived tasks', () => {
  const store = createStore(tasks)

  assert.deepEqual(store.list({ archived: true }), [])

  store.archive('t3')
  store.archive('t1')

  assert.deepEqual(ids(store.list({ archived: true })).sort(), ['t1', 't3'])
  assert.deepEqual(ids(store.list()), ['t2'])
})

test('restore puts a task back where it was', () => {
  const store = createStore(tasks)

  store.archive('t1')

  assert.equal(store.restore('t1'), true)
  assert.deepEqual(ids(store.list()), ['t1', 't2', 't3'])
  assert.deepEqual(store.list({ archived: true }), [])
})

test('both say whether they changed anything', () => {
  const store = createStore(tasks)

  assert.equal(store.archive('nope'), false)
  assert.equal(store.restore('nope'), false)
  assert.equal(store.restore('t1'), false)
  assert.equal(store.archive('t1'), true)
  assert.equal(store.archive('t1'), false)
  assert.equal(store.restore('t1'), true)
  assert.equal(store.restore('t1'), false)
})

test('a task read back has exactly the fields it had', () => {
  const store = createStore(tasks)

  store.archive('t3')

  assert.deepEqual(store.get('t3'), tasks[2])
  assert.deepEqual(store.list({ archived: true }), [tasks[2]])

  store.restore('t3')

  assert.deepEqual(store.list(), tasks)
})

test('what the store did before, it still does', () => {
  const store = createStore(tasks)

  store.archive('t2')

  assert.equal(store.complete('t3'), true)
  assert.equal(store.get('t3').done, true)

  store.add({ id: 't4', title: 'Sweep', tags: [], due: null, done: false })

  assert.deepEqual(ids(store.list()), ['t1', 't3', 't4'])
})
