/**
 * A token bucket for each key: `capacity` tokens, refilled at `refillPerSecond`. See
 * docs/rate-limit.md.
 */
export function createLimiter({ capacity, refillPerSecond, now = Date.now }) {
  const buckets = new Map()

  /** The key's bucket, brought up to the present. */
  function bucketFor(key) {
    const at = now()
    const bucket = buckets.get(key) ?? { tokens: capacity, at }
    const elapsed = Math.max(0, at - bucket.at)

    bucket.tokens = Math.min(capacity, bucket.tokens + (elapsed * refillPerSecond) / 1000)
    // Also when the clock went backwards: time is counted from the new reading.
    bucket.at = at
    buckets.set(key, bucket)

    return bucket
  }

  return {
    take(key, cost = 1) {
      if (!Number.isInteger(cost) || cost < 1) {
        throw new RangeError(`a cost is a positive whole number, not ${cost}`)
      }

      if (cost > capacity) {
        return { allowed: false, retryAfterMs: null }
      }

      const bucket = bucketFor(key)

      if (bucket.tokens < cost) {
        return {
          allowed: false,
          retryAfterMs: Math.ceil(((cost - bucket.tokens) / refillPerSecond) * 1000),
        }
      }

      bucket.tokens -= cost

      return { allowed: true, remaining: Math.floor(bucket.tokens) }
    },
  }
}
