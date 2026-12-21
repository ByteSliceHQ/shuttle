const LIMIT = 40

function cut(slug) {
  if (slug.length <= LIMIT) {
    return slug
  }

  const head = slug.slice(0, LIMIT)

  // The word ends exactly at the limit.
  if (slug[LIMIT] === '-') {
    return head
  }

  const lastBreak = head.lastIndexOf('-')

  return lastBreak === -1 ? head : head.slice(0, lastBreak)
}

/** A title as the last part of a URL. `taken` are the slugs already in use. */
export function slugify(title, taken = []) {
  const plain = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/['‘’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

  const base = cut(plain) === '' ? 'untitled' : cut(plain)

  if (!taken.includes(base)) {
    return base
  }

  let number = 2

  while (taken.includes(`${base}-${number}`)) {
    number += 1
  }

  return `${base}-${number}`
}
