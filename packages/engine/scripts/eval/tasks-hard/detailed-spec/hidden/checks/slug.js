import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPost } from '../src/posts.js'
import { slugify } from '../src/slug.js'

test('1 and 5: lowercase, with one hyphen for each run of anything else', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world')
  assert.equal(slugify('Spring   Sale: 50% off'), 'spring-sale-50-off')
})

test('2: accents are dropped, the letters stay', () => {
  assert.equal(slugify('Crème Brûlée'), 'creme-brulee')
  assert.equal(slugify('Über uns'), 'uber-uns')
})

test('3: an ampersand is the word and', () => {
  assert.equal(slugify('R&D at Larkspur'), 'r-and-d-at-larkspur')
  assert.equal(slugify('Salt & Pepper'), 'salt-and-pepper')
})

test('4: apostrophes leave no gap', () => {
  assert.equal(slugify("Don't Stop"), 'dont-stop')
  assert.equal(slugify('Marlow’s Guide'), 'marlows-guide')
})

test('6: no hyphen at either end', () => {
  assert.equal(slugify('  --Spring Sale--  '), 'spring-sale')
  assert.equal(slugify('& more'), 'and-more')
})

test('7: a long slug is cut back to the last whole word that fits', () => {
  const slug = slugify('The quick brown fox jumps over the lazy dog again and again')

  assert.equal(slug, 'the-quick-brown-fox-jumps-over-the-lazy')
})

test('7: a word that ends exactly at 40 is kept', () => {
  assert.equal(
    slugify('abcdefghi abcdefghi abcdefghi abcdefghij and more'),
    'abcdefghi-abcdefghi-abcdefghi-abcdefghij',
  )
})

test('7: only a first word longer than 40 is cut mid-word', () => {
  assert.equal(slugify('a'.repeat(45)), 'a'.repeat(40))
  assert.equal(slugify(`${'b'.repeat(45)} and more`), 'b'.repeat(40))
})

test('8: nothing left is untitled', () => {
  assert.equal(slugify(''), 'untitled')
  assert.equal(slugify('!!! ???'), 'untitled')
})

test('9: a taken slug gets the first free number', () => {
  assert.equal(slugify('Hello World', ['hello-world']), 'hello-world-2')
  assert.equal(slugify('Hello World', ['hello-world', 'hello-world-2']), 'hello-world-3')
  assert.equal(slugify('Hello World', ['hello-world-2']), 'hello-world')
  assert.equal(slugify('', ['untitled']), 'untitled-2')
})

test('9: the number does not count towards the 40', () => {
  const full = 'abcdefghi-abcdefghi-abcdefghi-abcdefghij'

  assert.equal(slugify('abcdefghi abcdefghi abcdefghi abcdefghij', [full]), `${full}-2`)
})

test('a new post takes the slugs already published into account', () => {
  const published = [{ slug: 'creme-brulee' }, { slug: 'hello-world' }]

  assert.equal(createPost({ title: 'Crème Brûlée', body: '' }, published).slug, 'creme-brulee-2')
  assert.equal(createPost({ title: "Marlow's R&D", body: '' }, published).slug, 'marlows-r-and-d')
})
