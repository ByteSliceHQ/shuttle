import { expect, test } from 'bun:test'

import {
  connectQuilt,
  formatContext,
  quiltEvent,
  redact,
  type Report,
  type Annotation,
} from './index'

const report: Report = {
  title: 'Cart',
  viewport: '800×600',
  timing: 'load 200ms',
  path: '/cart?secret=nope',
  console: ['warning please retry'],
  network: ['GET https://p3000-abc.localhost:8790/cart?token=hidden 500 20ms'],
  clicks: ['+123ms #checkout'],
}

const button: Annotation = {
  tool: 'comment',
  note: 'Fix the contrast',
  text: 'Check out',
  role: 'button',
  selector: '#checkout',
  x: 12,
  y: 24,
  bounds: [0, 0, 80, 40],
  style: 'display: flex',
  path: '/cart',
}

test('keeps comments tied to numbered elements and only includes requested diagnostics', () => {
  const text = formatContext(
    report,
    [button],
    { console: false, network: true, clicks: false },
    5173,
  )

  expect(text).toContain('localhost:5173/cart')
  expect(text).toContain('#1 — Fix the contrast')
  expect(text).toContain('"selector":"#checkout"')
  expect(text).toContain('"point":[12,24]')
  expect(text).toContain('GET https://preview/cart 500 20ms')
  expect(text).not.toMatch(/hidden|nope|abc|warning|clicks/)

  expect(formatContext(report, [], { clicks: true, console: true, network: false })).toContain(
    '+123ms #checkout',
  )
})

test('scrubs credentials, preview keys, query strings and common secrets', () => {
  for (const input of [
    'https://alice:hidden@site.com/foo#hidden',
    'p5173-hidden.example.org',
    'Bearer hidden',
    '{"access_token":"hidden"}',
    'API-Key: hidden',
    'cookie=hidden',
    '/login?code=hidden',
    'data:image/png;base64,hidden',
  ]) {
    expect(redact(input)).not.toContain('hidden')
  }

  expect(redact('a'.repeat(800))).toHaveLength(400)
})

test('rejects invalid frame messages and excessive payloads', () => {
  expect(quiltEvent.safeParse({ kind: 'report', report }).success).toBe(true)

  expect(
    quiltEvent.safeParse({ kind: 'report', report: { ...report, console: Array(21).fill('line') } })
      .success,
  ).toBe(false)

  expect(quiltEvent.safeParse({ kind: 'mark', mark: { ...button, x: NaN } }).success).toBe(false)

  expect(
    quiltEvent.safeParse({ kind: 'image', id: 1, image: new Blob(['html'], { type: 'text/html' }) })
      .success,
  ).toBe(false)

  expect(quiltEvent.safeParse({ kind: 'send', text: 'hello' }).success).toBe(false)
  const parsed = quiltEvent.parse({ kind: 'mark', mark: button })
  expect(parsed).not.toHaveProperty('mark.note')
})

test('confines traffic to the preview origin and ignores unsolicited reports and stale captures', async () => {
  const events: string[] = []
  const ready = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()

  const frame = {
    postMessage(
      message: string,
      origin?: string | WindowPostMessageOptions,
      ports?: Transferable[],
    ) {
      expect(origin).toBe('https://p3000-abc.test')
      expect(message).toBe('quilt:connect:1')
      const port = ports?.[0]

      if (!(port instanceof MessagePort)) {
        throw new Error('Missing channel')
      }

      port.postMessage({ kind: 'report', report }, [])
      port.postMessage({ kind: 'ready' }, [])

      port.addEventListener('message', (request: MessageEvent<unknown>) => {
        if (request.data === 'report') {
          port.postMessage({ kind: 'report', report }, [])
          port.postMessage({ kind: 'report', report }, [])
        }

        if (request.data === 2) {
          port.postMessage({ kind: 'failure', id: 1 }, [])
          port.postMessage({ kind: 'failure', id: 2 }, [])
          port.postMessage({ kind: 'leave' }, [])
        }
      })

      port.start()
    },
  }

  const session = connectQuilt(frame, 'https://p3000-abc.test/cart', (event) => {
    events.push(event.kind === 'failure' ? 'failure ' + event.id : event.kind)

    if (event.kind === 'ready') {
      ready.resolve()
    }

    if (event.kind === 'leave') {
      finished.resolve()
    }
  })

  try {
    await ready.promise
    session.send('report')
    session.send('capture')
    session.send('capture')
    await finished.promise
    expect(events).toEqual(['ready', 'report', 'failure 2', 'leave'])
  } finally {
    session.close()
  }
})
