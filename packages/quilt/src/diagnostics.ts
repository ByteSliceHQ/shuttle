import type { Report } from './index'
import { redact } from './shared'

function printable(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function record(list: string[], message: string, limit = 20) {
  list.push(redact('+' + Math.round(performance.now()) + 'ms ' + message))

  if (list.length > limit) {
    list.shift()
  }
}

export function diagnostics() {
  const script = document.currentScript?.getAttribute('src')

  const ownUrl =
    script !== undefined && script !== null ? new URL(script, location.href).href : null

  const logs: string[] = []
  const network: string[] = []
  const clicks: string[] = []

  for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)

    console[level] = (...args: unknown[]) => {
      original(...args)

      record(
        logs,
        level +
          ' ' +
          args
            .slice(0, 6)
            .map((value) => {
              if (value instanceof Error) {
                return value.stack ?? value.message
              }

              return printable(value) ? String(value) : '[object]'
            })
            .join(' '),
      )
    }
  }

  window.addEventListener('error', (event) => {
    record(logs, 'error ' + event.message + ' ' + event.filename + ':' + event.lineno)
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason

    record(
      logs,
      'rejection ' +
        (reason instanceof Error
          ? reason.message
          : printable(reason)
            ? String(reason)
            : '[object]'),
    )
  })

  function request(method: string, url: string) {
    const start = performance.now()
    const path = url.startsWith(location.origin + '/') ? url.slice(location.origin.length) : url

    return (status: number) => {
      record(
        network,
        method +
          ' ' +
          path +
          ' ' +
          (status === 0 ? 'failed or opaque' : status) +
          ' ' +
          Math.round(performance.now() - start) +
          'ms',
      )
    }
  }

  const browser: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> } = window
  const originalFetch = browser.fetch.bind(window)

  browser.fetch = async (input, init) => {
    const result = originalFetch(input, init)
    const req = input instanceof Request ? input : null

    const done = request(
      init?.method ?? req?.method ?? 'GET',
      input instanceof Request ? input.url : String(input),
    )

    try {
      const response = await result
      done(response.status)
      return response
    } catch (error) {
      done(0)
      throw error
    }
  }

  // oxlint-disable-next-line typescript/unbound-method -- SAFETY: called with the original XHR instance below.
  const open = XMLHttpRequest.prototype.open

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async: boolean = true,
    user?: string | null,
    password?: string | null,
  ) {
    open.call(this, method, url, async, user, password)
    const done = request(method, String(url))
    this.addEventListener('loadend', () => done(this.status), { once: true })
  }

  if ('PerformanceObserver' in window) {
    new PerformanceObserver((list) => {
      for (const item of list.getEntries()) {
        if (
          item instanceof PerformanceResourceTiming &&
          item.name !== ownUrl &&
          !['fetch', 'xmlhttprequest'].includes(item.initiatorType)
        ) {
          record(
            network,
            item.initiatorType + ' ' + item.name + ' ' + Math.round(item.duration) + 'ms',
          )
        }
      }
    }).observe({ type: 'resource', buffered: true })
  }

  return {
    click(selector: string) {
      record(clicks, selector, 10)
    },
    clear() {
      logs.length = network.length = clicks.length = 0
    },
    report(): Report {
      const nav = performance.getEntriesByType('navigation')[0]

      const timing =
        nav instanceof PerformanceNavigationTiming
          ? 'TTFB ' +
            Math.round(nav.responseStart) +
            'ms · DOM ready ' +
            Math.round(nav.domContentLoadedEventEnd) +
            'ms · load ' +
            Math.round(nav.loadEventEnd) +
            'ms'
          : ''

      return {
        path: redact(location.pathname),
        title: redact(document.title),
        viewport:
          innerWidth +
          '×' +
          innerHeight +
          ' @' +
          devicePixelRatio +
          'x · scroll ' +
          Math.round(scrollX) +
          ',' +
          Math.round(scrollY),
        timing,
        console: logs,
        network,
        clicks,
      }
    },
  }
}
