import { createLimiter } from './limiter.js'

/**
 * The front of the API. `route(request)` answers a request that is let through; a request is
 * `{ ip, path }` and an answer `{ status, headers, body }`.
 */
export function createServer({ route, now = Date.now }) {
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 1, now })

  return {
    handle(request) {
      const taken = limiter.take(request.ip)

      if (!taken.allowed) {
        return {
          status: 429,
          headers: { 'retry-after': String(Math.ceil(taken.retryAfterMs / 1000)) },
          body: 'Too many requests',
        }
      }

      return route(request)
    },
  }
}
