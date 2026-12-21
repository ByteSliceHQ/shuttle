/**
 * A small key-value store, kept in memory, that answers a moment later as a real one would.
 * Every method takes a Node-style callback last: `done(error)` or `done(null, result)`.
 */
export function createDb(seed = {}) {
  const rows = new Map(Object.entries(seed).map(([key, value]) => [key, structuredClone(value)]))

  return {
    /** The row at `key`. An error when there is none. */
    get(key, done) {
      setImmediate(() => {
        if (!rows.has(key)) {
          done(new Error(`no row at ${key}`))

          return
        }

        done(null, structuredClone(rows.get(key)))
      })
    },

    /** Writes the row at `key`, over whatever was there. */
    put(key, value, done) {
      setImmediate(() => {
        rows.set(key, structuredClone(value))
        done(null)
      })
    },

    /** The keys that start with `prefix`, in alphabetical order. */
    keys(prefix, done) {
      setImmediate(() => {
        done(
          null,
          [...rows.keys()].filter((key) => key.startsWith(prefix)).sort(),
        )
      })
    },
  }
}
