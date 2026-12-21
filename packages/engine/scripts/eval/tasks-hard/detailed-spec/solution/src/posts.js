import { slugify } from './slug.js'

/**
 * A new post from what the editor sent. `posts` are the ones already published, each with the
 * `slug` it is served at.
 */
export function createPost(draft, posts) {
  return {
    title: draft.title,
    body: draft.body,
    slug: slugify(
      draft.title,
      posts.map((post) => post.slug),
    ),
  }
}
