import assert from 'node:assert/strict'
import { test } from 'node:test'

import { search } from '../src/query.js'

const tasks = [
  { id: 't1', title: 'Buy flour', tags: ['baking', 'shop'], due: '2024-03-09', done: true },
  { id: 't2', title: 'Call Marlow', tags: [], due: null, done: false },
  { id: 't3', title: 'Order flour sacks', tags: ['shop'], due: '2024-03-20', done: false },
  { id: 't4', title: 'Go shopping', tags: ['Shopping'], due: '2024-03-10', done: false },
]

const ids = (text) => search(tasks, text).map((task) => task.id)

test('tag: matches the whole tag, whatever the case', () => {
  assert.deepEqual(ids('tag:shop'), ['t1', 't3'])
  assert.deepEqual(ids('tag:SHOP'), ['t1', 't3'])
  assert.deepEqual(ids('tag:shopping'), ['t4'])
  assert.deepEqual(ids('tag:nothing'), [])
})

test('-tag: matches what does not have the tag', () => {
  assert.deepEqual(ids('-tag:shop'), ['t2', 't4'])
  assert.deepEqual(ids('tag:shop -tag:baking'), ['t3'])
})

test('a minus in front of a word leaves out titles that contain it', () => {
  assert.deepEqual(ids('-flour'), ['t2', 't4'])
  assert.deepEqual(ids('flour -SACKS'), ['t1'])
})

test('due:before: is strictly before, and never a task with no due date', () => {
  assert.deepEqual(ids('due:before:2024-03-10'), ['t1'])
  assert.deepEqual(ids('due:before:2024-03-09'), [])
  assert.deepEqual(ids('due:before:2025-01-01'), ['t1', 't3', 't4'])
})

test('terms hold together, with what worked before', () => {
  assert.deepEqual(ids('tag:shop is:open due:before:2024-04-01'), ['t3'])
  assert.deepEqual(ids('flour is:done'), ['t1'])
  assert.deepEqual(ids(''), ['t1', 't2', 't3', 't4'])
})
