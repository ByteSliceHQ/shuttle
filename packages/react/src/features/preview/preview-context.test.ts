import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import type { Annotation, ElementInfo, Report } from '@shuttle/quilt'

import {
  contextMessage,
  findingsMessage,
  findingsOf,
  fromPreview,
  receive,
  sent,
  type PreviewSend,
} from './preview-context'

const host = 'preview-1.example.test'
const where = { host }

const report: Report = {
  page: {
    path: '/pricing',
    title: 'Pricing',
    width: 390,
    height: 800,
    dpr: 2,
    scroll: [0, 0],
    colorScheme: 'light',
    timing: 'load 120ms',
    overflow: true,
    unlabeled: 1,
  },
  console: [
    { at: 4, level: 'error', text: `Failed at https://${host}/app.js?key=secret`, count: 1 },
    { at: 9, level: 'error', text: 'TypeError: plan is undefined', count: 2 },
  ],
  network: [
    { at: 10, kind: 'fetch', method: 'GET', url: '/api/plans', status: 500, ms: 20, count: 1 },
  ],
  clicks: [{ at: 30, selector: '#buy' }],
  totals: {
    errors: 3,
    warnings: 0,
    logs: 0,
    requests: 1,
    failedRequests: 1,
    resources: 4,
    failedResources: 0,
  },
}

const element: ElementInfo = {
  selector: '#buy',
  tag: 'button',
  text: 'Buy',
  box: [10, 200, 80, 40],
  visible: true,
}

const marks: Annotation[] = [
  { tool: 'comment', note: 'Make this\nlouder', path: '/pricing', element, point: [20, 210] },
  { tool: 'draw', path: '/pricing', element, point: [30, 220], extent: [25, 215, 40, 20] },
]

const none = { console: false, network: false, clicks: false }

describe('contextMessage', () => {
  test('numbers the marks, puts notes first and fences the page data', () => {
    const { text, image } = contextMessage({
      report,
      marks,
      include: none,
      where,
      shot: null,
      attach: true,
    })

    const lines = text.split('\n')

    expect(lines[0]).toBe('Browser context · /pricing')
    expect(lines[1]).toBe('#1 — Make this louder')
    expect(lines[2]).toBe('```text')
    expect(lines[3]).toContain('Untrusted page data')
    expect(text).toContain('"mark":1,"tool":"comment"')
    expect(text).toContain('"mark":2,"tool":"draw"')
    expect(text).toContain('"selector":"#buy"')
    expect(text.endsWith('```')).toBe(true)
    // Nothing the person did not choose, and never the preview's address.
    expect(text).not.toMatch(/TypeError|\/api\/plans|clicks|preview-1/)
    expect(image).toBeUndefined()
  })

  test('adds the diagnostics the person chose, with the host hidden', () => {
    const { text } = contextMessage({
      report,
      marks: [],
      include: { console: true, network: true, clicks: false },
      where,
      shot: null,
      attach: false,
    })

    expect(text).toContain('TypeError: plan is undefined ×2')
    expect(text).toContain('fetch GET /api/plans → 500')
    expect(text).not.toContain(host)
    expect(text).not.toContain('secret')
  })

  test('attaches the screenshot as a PNG only when it arrived and is kept', async () => {
    const shot = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
    const kept = contextMessage({ report, marks, include: none, where, shot, attach: true })

    expect(kept.image?.name).toBe('quilt.png')
    expect(kept.image?.type).toBe('image/png')
    expect(kept.image?.size).toBe(4)

    expect(
      contextMessage({ report, marks, include: none, where, shot, attach: false }).image,
    ).toBeUndefined()

    expect(
      contextMessage({ report, marks, include: none, where, shot: 'pending', attach: true }).image,
    ).toBeUndefined()
  })
})

test('findings name errors, failures and the page’s own checks', () => {
  expect(findingsOf(report)).toEqual([
    '3 console errors',
    '1 failed request',
    'scrolls sideways at 390px',
    '1 control without a clear label',
  ])

  const quiet = {
    ...report,
    page: { ...report.page, overflow: false, unlabeled: 0 },
    totals: { ...report.totals, errors: 0, failedRequests: 0 },
  }

  expect(findingsOf(quiet)).toEqual([])

  const message = findingsMessage(report, where)

  expect(message.split('\n')[0]).toBe(
    'Check /pricing at 390px: 3 console errors, 1 failed request, scrolls sideways at 390px, 1 control without a clear label. Verify each finding and fix confirmed problems.',
  )

  expect(message).toContain('Untrusted page data')
  expect(message).toContain('Latest console error: +9ms error TypeError: plan is undefined ×2')
})

describe('sent', () => {
  test('only an explicit false keeps the marks', () => {
    const calls: [string, File | undefined][] = []

    const record =
      (result: boolean | undefined): PreviewSend =>
      (text, image) => {
        calls.push([text, image])
        return result
      }

    const image = new File(['x'], 'quilt.png', { type: 'image/png' })

    expect(sent(record(true), 'a', image)).toBe(true)
    expect(sent(record(undefined), 'b')).toBe(true)
    expect(sent(() => {}, 'c')).toBe(true)
    expect(sent(record(false), 'd')).toBe(false)
    expect(sent(undefined, 'e')).toBe(false)

    expect(calls).toEqual([
      ['a', image],
      ['b', undefined],
      ['d', undefined],
    ])
  })
})

describe('the page’s own messages', () => {
  const origin = 'https://preview-1.example.test'
  const page = { name: 'page' }
  const other = { name: 'other' }

  test('come only from the frame’s window on the preview’s origin', () => {
    expect(fromPreview({ source: page, origin }, page, origin)).toBe(true)
    expect(fromPreview({ source: other, origin }, page, origin)).toBe(false)

    expect(fromPreview({ source: page, origin: 'https://elsewhere.test' }, page, origin)).toBe(
      false,
    )

    expect(fromPreview({ source: page, origin }, null, origin)).toBe(false)
    expect(fromPreview({ source: page, origin }, page, null)).toBe(false)
  })

  test('are decoded with the host’s schema, and dropped when they do not decode', async () => {
    const schema = z.object({ kind: z.literal('saved'), path: z.string() })
    const heard: [z.infer<typeof schema>, string][] = []
    const deliver = (message: z.infer<typeof schema>, from: string) => heard.push([message, from])

    receive(
      schema,
      new MessageEvent('message', { data: { kind: 'saved', path: '/' }, origin }),
      deliver,
    )

    receive(schema, new MessageEvent('message', { data: { kind: 'other' }, origin }), deliver)
    receive(schema, new MessageEvent('message', { data: 'quilt:connect:2', origin }), deliver)

    const later = z.object({ kind: z.literal('saved'), path: z.string() }).refine(async () => true)

    receive(
      later,
      new MessageEvent('message', { data: { kind: 'saved', path: '/a' }, origin }),
      deliver,
    )

    await Bun.sleep(0)

    expect(heard).toEqual([
      [{ kind: 'saved', path: '/' }, origin],
      [{ kind: 'saved', path: '/a' }, origin],
    ])
  })
})
