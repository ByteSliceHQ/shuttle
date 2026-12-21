/** Resolves a moment later, as a real store would. */
const later = () => new Promise((resolve) => setImmediate(resolve))

/**
 * A small key-value store, kept in memory, that answers a moment later as a real one would.
 * Every method returns a promise.
 */
export function createDb(seed = {}) {
  const rows = new Map(Object.entries(seed).map(([key, value]) => [key, structuredClone(value)]))

  return {
    /** The row at `key`. Rejects when there is none. */
    async get(key) {
      await later()

      if (!rows.has(key)) {
        throw new Error(`no row at ${key}`)
      }

      return structuredClone(rows.get(key))
    },

    /** Writes the row at `key`, over whatever was there. */
    async put(key, value) {
      await later()
      rows.set(key, structuredClone(value))
    },

    /** The keys that start with `prefix`, in alphabetical order. */
    async keys(prefix) {
      await later()

      return [...rows.keys()].filter((key) => key.startsWith(prefix)).sort()
    },
  }
}
