import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPost } from '../src/posts.js'

test('a new post keeps its title and body', () => {
  const post = createPost({ title: 'Hello World', body: 'First.' }, [])

  assert.equal(post.title, 'Hello World')
  assert.equal(post.body, 'First.')
})

test('a new post is served at a slug made from its title', () => {
  assert.equal(createPost({ title: 'Hello World', body: 'First.' }, []).slug, 'hello-world')
})
