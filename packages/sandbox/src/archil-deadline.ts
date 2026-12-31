/**
 * How long Shuttle waits for Archil. Every call to it ends: with its answer, or with an
 * `ArchilTimeoutError` when none comes in the time that kind of call is given.
 */

export interface ArchilLimits {
  /** A control-plane call that answers at once. */
  readonly answerMs: number
  /** A control-plane call that answers once a sandbox has started (`?wait=true`). */
  readonly transitionMs: number
  /** Opening a process connection. */
  readonly openMs: number
  /** A process connection's answer to a start, an attach, a kill or a resize. */
  readonly processMs: number
  /** What is put in place in a sandbox before the first command there. */
  readonly prepareMs: number
}

export const ARCHIL_LIMITS: ArchilLimits = {
  answerMs: 20_000,
  transitionMs: 180_000,
  openMs: 15_000,
  processMs: 30_000,
  prepareMs: 60_000,
}

/** Archil did not answer in time. Whether it did what was asked is not known. */
export class ArchilTimeoutError extends Error {
  constructor(
    /** What was asked, as in "start a command". */
    readonly asked: string,
    readonly limitMs: number,
  ) {
    super(`Archil did not answer within ${String(limitMs / 1000)} seconds: ${asked}`)
    this.name = 'ArchilTimeoutError'
  }
}

/**
 * What `work` gives, or an `ArchilTimeoutError` once `limitMs` has passed. The signal it is given
 * is aborted then, for whatever it holds open; `work` is not waited for after that, so work that
 * ignores the signal is bounded too.
 */
export async function within<T>(
  limitMs: number,
  asked: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const late = Promise.withResolvers<never>()
  const abort = new AbortController()

  const timer = setTimeout(() => {
    const reason = new ArchilTimeoutError(asked, limitMs)

    late.reject(reason)
    abort.abort(reason)
  }, limitMs)

  try {
    return await Promise.race([work(abort.signal), late.promise])
  } finally {
    clearTimeout(timer)
  }
}
