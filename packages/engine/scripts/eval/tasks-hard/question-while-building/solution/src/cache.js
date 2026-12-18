/**
 * A cache of at most `capacity` entries, each good for `ttlMs` after it was last set. When it is
 * full, an expired entry is dropped first, then the least recently used.
 */
export function createCache({ capacity, ttlMs, now = Date.now }) {
  // A Map keeps its keys in the order they were set, so the first is the least recently used.
  const entries = new Map()

  const live = (entry) => entry !== undefined && now() < entry.expiresAt

  function prune() {
    for (const [key, entry] of entries) {
      if (!live(entry)) {
        entries.delete(key)
      }
    }
  }

  return {
    get(key) {
      const entry = entries.get(key)

      if (!live(entry)) {
        entries.delete(key)

        return undefined
      }

      entries.delete(key)
      entries.set(key, entry)

      return entry.value
    },

    set(key, value) {
      entries.delete(key)
      prune()

      if (entries.size >= capacity) {
        entries.delete(entries.keys().next().value)
      }

      entries.set(key, { value, expiresAt: now() + ttlMs })
    },

    has(key) {
      return live(entries.get(key))
    },

    delete(key) {
      return entries.delete(key)
    },

    size() {
      prune()

      return entries.size
    },
  }
}
