export const modes = ['browse', 'inspect', 'comment', 'draw'] as const
export type Mode = (typeof modes)[number]

/** What the host asks of the page and expects one answer to, matched by id. */
export type Ask =
  | { readonly ask: 'report' }
  | { readonly ask: 'elements'; readonly selector: string; readonly limit: number }
  | {
      readonly ask: 'capture'
      /** Capture this element's box instead of the viewport. */
      readonly selector?: string
      /** The most device pixels per CSS pixel. Agents get 1 to keep images small. */
      readonly scale?: number
    }

export type Command = Mode | 'undo' | 'clear' | (Ask & { readonly id: number })

/** Bumped whenever a message changes shape, so a stale bridge stays browse-only. */
export const connect = 'quilt:connect:2'
export const markLimit = 20
export const lineLimit = 400
/** At most this many elements describe one selector. */
export const elementLimit = 10

const secretKey = String.raw`(?:password|passwd|secret|authorization|cookie|session[-_]?id|[\w-]*token|api[-_]?key)`
const secretPair = new RegExp(String.raw`(${secretKey})(["']?\s*[:=]\s*["']?)[^\s"',;}&]+`, 'gi')

/**
 * Removes what commonly carries a credential from page text: URL passwords, query parameters and
 * fragments, bearer tokens, `key=value` secrets and well-known token prefixes. Plain prose keeps
 * its punctuation. Whitespace collapses to one line and the result is at most `limit` long.
 */
export function redact(value: string, limit = lineLimit): string {
  return (
    value
      // Bounds the work below: no line survives longer than this anyway.
      .slice(0, limit * 4)
      .replace(/\b(?:data|blob):[^\s"')]+/gi, '[inline resource]')
      .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1')
      .replace(/(https?:\/\/[^\s#"')]*)#[^\s"')]*/gi, '$1')
      // A parameter list, wherever it appears. A lone `?` or `#` in prose stays.
      .replace(/[?#](?=[\w.%[\]-]+=)[^\s"')]*/g, '')
      .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [redacted]')
      .replace(secretPair, '$1$2[redacted]')
      .replace(/\b(?:sk-|ghp_|gho_|github_pat_|xox[abpr]-|eyJ)[\w.-]{12,}/g, '[redacted]')
      // Page text never closes the fence the context is quoted in.
      .replace(/`{3,}/g, "'''")
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit)
  )
}

/** Names the preview by its port rather than its address, which is a key to it. */
export function hideHost(value: string, host: string): string {
  if (host === '') {
    return value
  }

  return value
    .replaceAll('https://' + host, '')
    .replaceAll('http://' + host, '')
    .replaceAll(host, 'preview')
}
