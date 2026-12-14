import type { ClickEntry, LogEntry, NetworkEntry, Report } from './index'
import { hideHost, lineLimit, redact } from './shared'

/** How much of one message is kept before redaction cuts it to a line. */
const rawLimit = 2000
/** Resources slower than this are kept even when they loaded. */
const slowResourceMs = 1000

type Level = LogEntry['level']

interface Ring<T> {
  readonly items: T[]
  readonly limit: number
}

function ring<T>(limit: number): Ring<T> {
  return { items: [], limit }
}

function now() {
  return Math.round(performance.now())
}

/**
 * Adds an entry, or counts it against the same entry already held. A message logged in a loop
 * takes one slot, so it cannot push out everything else.
 */
function push<T extends { at: number; count: number }>(
  buffer: Ring<T>,
  entry: T,
  same: (held: T) => boolean,
) {
  const index = buffer.items.findIndex(same)

  if (index >= 0) {
    const [held] = buffer.items.splice(index, 1)

    if (held !== undefined) {
      buffer.items.push({ ...held, at: entry.at, count: held.count + 1 })
      return
    }
  }

  buffer.items.push(entry)

  if (buffer.items.length > buffer.limit) {
    buffer.items.shift()
  }
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

function isPrintable(value: unknown): value is string | number | boolean | bigint {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  )
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isFunction(value: unknown): value is (...args: never[]) => void {
  return typeof value === 'function'
}

/** A short, depth-limited rendering of a logged value. Getters that throw are skipped. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: console arguments can be anything; this only renders them as text, never reads them as data.
export function brief(value: unknown, depth = 2): string {
  if (isPrintable(value)) {
    return String(value).slice(0, rawLimit)
  }

  if (value === null || value === undefined) {
    return String(value)
  }

  if (value instanceof Error) {
    return (value.stack ?? value.name + ': ' + value.message).slice(0, rawLimit)
  }

  if (value instanceof Element) {
    return '<' + value.localName + (value.id === '' ? '' : '#' + value.id) + '>'
  }

  if (isFunction(value)) {
    return '[function ' + (value.name === '' ? 'anonymous' : value.name) + ']'
  }

  if (depth === 0 || !isObject(value)) {
    return Array.isArray(value) ? `[${value.length} items]` : '{…}'
  }

  try {
    if (Array.isArray(value)) {
      const items: unknown[] = value.slice(0, 6)
      const more = value.length > 6 ? `, …${value.length - 6} more` : ''

      return '[' + items.map((item) => brief(item, depth - 1)).join(', ') + more + ']'
    }

    const entries: [string, unknown][] = Object.entries(value)
    const shown = entries.slice(0, 8).map(([key, item]) => key + ': ' + brief(item, depth - 1))

    return '{' + shown.join(', ') + (entries.length > 8 ? ', …' : '') + '}'
  } catch {
    return '{…}'
  }
}

const zero = () => ({
  errors: 0,
  warnings: 0,
  logs: 0,
  requests: 0,
  failedRequests: 0,
  resources: 0,
  failedResources: 0,
})

function urlOf(raw: string) {
  return raw.startsWith(location.origin + '/') ? raw.slice(location.origin.length) : raw
}

function scrub(text: string) {
  return redact(hideHost(text, location.host), lineLimit)
}

function byTime(a: { at: number }, b: { at: number }) {
  return a.at - b.at
}

function observe(type: string, read: (list: PerformanceObserverEntryList) => void) {
  try {
    new PerformanceObserver(read).observe({ type, buffered: true })
  } catch {
    // A browser that does not report this kind of entry.
  }
}

/** A layout shift, which the DOM types do not describe. */
interface LayoutShift extends PerformanceEntry {
  readonly value: number
  readonly hadRecentInput: boolean
}

function isLayoutShift(entry: PerformanceEntry): entry is LayoutShift {
  return 'value' in entry && 'hadRecentInput' in entry
}

function named(value: string | null | undefined): boolean {
  return (value ?? '').trim() !== ''
}

/** Visible controls a screen reader has no name for. Page text never leaves the page. */
function unlabeled() {
  let count = 0

  for (const element of document.querySelectorAll<HTMLElement>(
    'button,input:not([type=hidden]),select,textarea,[role=button],a[href]',
  )) {
    if (
      element.getClientRects().length === 0 ||
      getComputedStyle(element).visibility === 'hidden' ||
      element.closest('[inert]') !== null ||
      named(element.getAttribute('aria-label')) ||
      named(element.title) ||
      (element.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .some((id) => named(document.getElementById(id)?.textContent)) ||
      ('labels' in element &&
        element.labels instanceof NodeList &&
        Array.from(element.labels).some((label) => named(label.textContent))) ||
      element.matches('input[type=submit],input[type=reset]') ||
      (element instanceof HTMLInputElement && element.type === 'button' && named(element.value)) ||
      (!element.matches('select,textarea,input') && named(element.textContent)) ||
      named(element.getAttribute('alt')) ||
      Array.from(element.querySelectorAll('img[alt]')).some((img) => named(img.getAttribute('alt')))
    ) {
      continue
    }

    count += 1

    if (count === 1000) {
      break
    }
  }

  return count
}

/** Keeps the page's recent console, network and click history, and counts what it drops. */
export function diagnostics() {
  const script = document.currentScript?.getAttribute('src')

  const ownUrl =
    script !== undefined && script !== null ? new URL(script, location.href).href : null

  const important = ring<LogEntry>(30)
  const chatter = ring<LogEntry>(30)
  const requests = ring<NetworkEntry>(40)
  const resources = ring<NetworkEntry>(20)
  const clicks: ClickEntry[] = []

  const totals = zero()
  const vitals = { lcp: 0, cls: 0 }

  /** While Quilt itself works, such as rendering a screenshot, what it logs and fetches is not the page's. */
  let muted = 0

  function log(level: Level, text: string) {
    if (muted > 0) {
      return
    }

    totals[level === 'error' ? 'errors' : level === 'warn' ? 'warnings' : 'logs'] += 1
    const entry: LogEntry = { at: now(), level, text: text.slice(0, rawLimit), count: 1 }

    push(level === 'error' || level === 'warn' ? important : chatter, entry, (held) => {
      return held.level === level && held.text === entry.text
    })
  }

  function request(entry: NetworkEntry) {
    if (muted > 0) {
      return
    }

    const failed = entry.status !== undefined && (entry.status === 0 || entry.status >= 400)
    const xhr = entry.kind === 'fetch' || entry.kind === 'xhr'

    // A resource that fails is seen twice: as an error event and in resource timing, in either
    // order. It is one failure, kept with the better status of the two.
    const twin = xhr
      ? -1
      : resources.items.findIndex(
          (held) =>
            held.url === entry.url &&
            held.status !== undefined &&
            (held.status === 0 || held.status >= 400) &&
            Math.abs(held.at - entry.at) < 5000,
        )

    if (failed && twin !== -1) {
      const held = resources.items[twin]

      if (held !== undefined && held.status === 0 && entry.status !== 0) {
        resources.items[twin] = { ...held, status: entry.status }
      }

      return
    }

    if (xhr) {
      totals.requests += 1
      totals.failedRequests += failed ? 1 : 0
    } else {
      totals.resources += 1
      totals.failedResources += failed ? 1 : 0

      // Only resources worth looking at take a slot: the rest are counted.
      if (!failed && entry.ms < slowResourceMs) {
        return
      }
    }

    push(xhr ? requests : resources, entry, (held) => {
      return (
        held.kind === entry.kind &&
        held.method === entry.method &&
        held.url === entry.url &&
        held.status === entry.status
      )
    })
  }

  for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)

    console[level] = (...args: unknown[]) => {
      original(...args)

      log(
        level,
        args
          .slice(0, 6)
          .map((value) => brief(value))
          .join(' '),
      )
    }
  }

  window.addEventListener(
    'error',
    (event: Event) => {
      if (event instanceof ErrorEvent) {
        log(
          'error',
          (event.error instanceof Error ? brief(event.error) : event.message) +
            ' at ' +
            event.filename +
            ':' +
            event.lineno,
        )

        return
      }

      // A script, image or stylesheet that failed to load. It reaches the window while capturing.
      const target = event.target

      if (target instanceof HTMLElement) {
        const source = target.getAttribute('src') ?? target.getAttribute('href') ?? ''

        if (source !== '') {
          request({
            at: now(),
            kind: target.localName,
            method: 'GET',
            url: urlOf(new URL(source, location.href).href),
            status: 0,
            ms: 0,
            count: 1,
          })
        }
      }
    },
    true,
  )

  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason
    log('error', 'unhandled rejection ' + brief(reason))
  })

  function track(kind: 'fetch' | 'xhr', method: string, url: string) {
    const start = performance.now()

    return (status: number) => {
      request({
        at: now(),
        kind,
        method: method.toUpperCase().slice(0, 16),
        url: urlOf(url),
        status,
        ms: Math.round(performance.now() - start),
        count: 1,
      })
    }
  }

  const browser: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> } = window
  const originalFetch = browser.fetch.bind(window)

  browser.fetch = async (input, init) => {
    const pending = originalFetch(input, init)
    const req = input instanceof Request ? input : null
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input
    const done = track('fetch', init?.method ?? req?.method ?? 'GET', url)

    try {
      const response = await pending
      done(response.status)
      return response
    } catch (error) {
      done(0)
      throw error
    }
  }

  // oxlint-disable-next-line typescript/unbound-method -- SAFETY: called with the original XHR instance below.
  const open = XMLHttpRequest.prototype.open
  /** The request each XHR last opened. Opening it again replaces it rather than adding one. */
  const opened = new WeakMap<XMLHttpRequest, (status: number) => void>()

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async: boolean = true,
    user?: string | null,
    password?: string | null,
  ) {
    open.call(this, method, url, async, user, password)
    const first = !opened.has(this)
    opened.set(this, track('xhr', method, String(url)))

    if (first) {
      this.addEventListener('loadend', () => opened.get(this)?.(this.status))
    }
  }

  if ('PerformanceObserver' in window) {
    observe('resource', (list) => {
      for (const item of list.getEntries()) {
        if (
          item instanceof PerformanceResourceTiming &&
          item.name !== ownUrl &&
          !['fetch', 'xmlhttprequest'].includes(item.initiatorType)
        ) {
          // Chrome says how a resource was answered. Elsewhere a failure is seen as an error event.
          const status = item.responseStatus

          request({
            at: Math.round(item.startTime),
            kind: item.initiatorType.slice(0, 40),
            method: 'GET',
            url: urlOf(item.name),
            status: isNumber(status) && status > 0 ? status : undefined,
            ms: Math.round(item.duration),
            count: 1,
          })
        }
      }
    })

    observe('largest-contentful-paint', (list) => {
      vitals.lcp = Math.round(list.getEntries().at(-1)?.startTime ?? vitals.lcp)
    })

    observe('layout-shift', (list) => {
      for (const item of list.getEntries()) {
        if (isLayoutShift(item) && !item.hadRecentInput && isNumber(item.value)) {
          vitals.cls += item.value
        }
      }
    })
  }

  function timing() {
    const nav = performance.getEntriesByType('navigation')[0]
    const parts: string[] = []

    if (nav instanceof PerformanceNavigationTiming) {
      parts.push(
        'TTFB ' + Math.round(nav.responseStart) + 'ms',
        'DOM ready ' + Math.round(nav.domContentLoadedEventEnd) + 'ms',
        'load ' + Math.round(nav.loadEventEnd) + 'ms',
      )
    }

    if (vitals.lcp > 0) {
      parts.push('LCP ' + vitals.lcp + 'ms')
    }

    parts.push('CLS ' + vitals.cls.toFixed(3))
    return parts.join(' · ')
  }

  return {
    click(selector: string) {
      clicks.push({ at: now(), selector })

      if (clicks.length > 10) {
        clicks.shift()
      }
    },
    /** Runs Quilt's own work without recording it as the page's. */
    async quietly<T>(work: () => Promise<T>): Promise<T> {
      muted += 1

      try {
        return await work()
      } finally {
        muted -= 1
      }
    },
    clear() {
      for (const buffer of [important, chatter, requests, resources]) {
        buffer.items.length = 0
      }

      clicks.length = 0

      Object.assign(totals, zero())
    },
    /** Everything held, redacted here as well as by whoever reads it. */
    report(): Report {
      return {
        page: {
          path: scrub(location.pathname),
          title: scrub(document.title),
          width: innerWidth,
          height: innerHeight,
          dpr: Math.round(devicePixelRatio * 100) / 100,
          scroll: [Math.round(scrollX), Math.round(scrollY)],
          colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
          timing: timing(),
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          unlabeled: unlabeled(),
        },
        console: [...important.items, ...chatter.items]
          .map((entry) => ({ ...entry, text: scrub(entry.text) }))
          .toSorted(byTime),
        network: [...requests.items, ...resources.items]
          .map((entry) => ({ ...entry, url: scrub(entry.url) }))
          .toSorted(byTime),
        clicks: clicks.map((entry) => ({ ...entry, selector: scrub(entry.selector) })),
        totals: { ...totals },
      }
    },
  }
}
