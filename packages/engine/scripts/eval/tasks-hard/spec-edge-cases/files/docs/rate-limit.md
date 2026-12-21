# Rate limiting

A token bucket for each key. This replaces the fixed one-second window, which let a caller send
twice the limit across a window's edge.

```js
const limiter = createLimiter({ capacity, refillPerSecond, now })

limiter.take(key, cost) // cost is 1 when left out
```

`now` returns milliseconds and is `Date.now` when left out. `take` answers with one of:

```js
{ allowed: true, remaining }
{ allowed: false, retryAfterMs }
```

## Rules

1. Every key has a bucket of its own, which starts full: `capacity` tokens.
2. A bucket refills all the time at `refillPerSecond` tokens a second, and never holds more than
   `capacity`. Parts of a token count: half a second at one token a second is half a token.
3. `take` is allowed when the bucket holds at least `cost` tokens, and takes them. `remaining` is
   the whole tokens left afterwards, rounded down.
4. A `take` that is refused takes nothing. `retryAfterMs` is how long until the bucket will hold
   `cost` tokens, rounded up to a whole millisecond.
5. A `cost` greater than `capacity` can never be allowed. It is refused with `retryAfterMs: null`
   and takes nothing.
6. A `cost` that is not a positive whole number throws a `RangeError`.
7. Clocks jump. If `now` is earlier than the last time a bucket was looked at, the bucket neither
   gains nor loses tokens for it, and its time is counted from the new reading.

## The server

The server gives every IP address a bucket of 5 tokens that refills at 1 a second, and a request
costs 1. A refused request is answered with status 429, the body `Too many requests`, and a
`retry-after` header: the wait in whole seconds, rounded up, as text.
