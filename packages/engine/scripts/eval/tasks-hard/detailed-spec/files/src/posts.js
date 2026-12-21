/**
 * A new post from what the editor sent. `posts` are the ones already published, each with the
 * `slug` it is served at.
 */
export function createPost(draft, posts) {
  return {
    title: draft.title,
    body: draft.body,
    // A placeholder until slugs are done properly. It does not look at `posts` at all.
    slug: draft.title.toLowerCase().split(' ').join('-'),
  }
}
