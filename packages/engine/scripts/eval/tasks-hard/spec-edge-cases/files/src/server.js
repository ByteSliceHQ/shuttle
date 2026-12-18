import { createLimiter } from './limiter.js'

/**
 * The front of the API. `route(request)` answers a request that is let through; a request is
 * `{ ip, path }` and an answer `{ status, headers, body }`.
 */
export function createServer({ route, now = Date.now }) {
  const limiter = createLimiter({ limit: 5, windowMs: 1000, now })

  return {
    handle(request) {
      if (!limiter.allow(request.ip)) {
        return { status: 429, headers: {}, body: 'Too many requests' }
      }

      return route(request)
    },
  }
}
