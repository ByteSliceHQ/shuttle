/**
 * At most `limit` calls for a key in each window of `windowMs`. Windows are fixed: they start at
 * multiples of `windowMs`, whenever the key's first call was.
 */
export function createLimiter({ limit, windowMs, now = Date.now }) {
  const counts = new Map()

  return {
    /** Whether this call is within the limit. Counts it if so. */
    allow(key) {
      const window = Math.floor(now() / windowMs)
      const entry = counts.get(key)

      if (entry === undefined || entry.window !== window) {
        counts.set(key, { window, count: 1 })

        return true
      }

      if (entry.count >= limit) {
        return false
      }

      entry.count += 1

      return true
    },
  }
}
