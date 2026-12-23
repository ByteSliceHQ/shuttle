import { hasText } from './text'

/** Run ids start with a base36 millisecond timestamp (`run_<ms36>_<counter>_<entropy>`). */
export function runCreatedAt(runId: string): number | undefined {
  const stamp = runId.split('_')[1]

  if (!hasText(stamp)) {
    return undefined
  }

  const ms = Number.parseInt(stamp, 36)
  return Number.isFinite(ms) ? ms : undefined
}

export function relativeTime(then: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000))

  if (seconds < 45) {
    return 'just now'
  }

  const minutes = Math.round(seconds / 60)

  if (minutes < 60) {
    return `${minutes}m ago`
  }

  const hours = Math.round(minutes / 60)

  if (hours < 24) {
    return `${hours}h ago`
  }

  return `${Math.round(hours / 24)}d ago`
}

/** Compact sidebar stamp: `now`, `1m`, `3h`, `6d`, `2w`, `11mo`, `3y`. */
export function compactRelativeTime(then: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000))

  if (seconds < 45) {
    return 'now'
  }

  const minutes = Math.round(seconds / 60)

  if (minutes < 60) {
    return `${minutes}m`
  }

  const hours = Math.round(minutes / 60)

  if (hours < 24) {
    return `${hours}h`
  }

  const days = Math.round(hours / 24)

  if (days < 7) {
    return `${days}d`
  }

  if (days < 30) {
    return `${Math.floor(days / 7)}w`
  }

  if (days < 365) {
    return `${Math.floor(days / 30)}mo`
  }

  return `${Math.floor(days / 365)}y`
}

/** Absolute timestamp for tooltips next to compact stamps. */
export function fullDateTime(ts: number): string {
  return new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

export function clockTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** A length of time as a line of work says it: `0.4s`, `4.2s`, `12s`, `3m 5s`. */
export function shortDuration(durationMs: number): string {
  if (durationMs >= 60_000) {
    const minutes = Math.floor(durationMs / 60_000)
    const seconds = Math.round((durationMs % 60_000) / 1000)
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
  }

  if (durationMs >= 10_000) {
    return `${Math.round(durationMs / 1000)}s`
  }

  const fixed = Math.max(0.1, durationMs / 1000).toFixed(1)
  return fixed.endsWith('.0') ? `${fixed.slice(0, -2)}s` : `${fixed}s`
}
