import { test, expect } from 'bun:test'

import {
  appBrief,
  previewIssues,
  isStarterGoal,
  appDocument,
  previewNote,
  PreviewEvent,
} from './app-preview'
import { resolveBrowserTarget } from './sandbox'

test('the opt-in starter asks for a runnable file without replacing the request', () => {
  expect(isStarterGoal('Fix index.html')).toBe(false)
  expect(isStarterGoal(appBrief('A timer'))).toBe(true)
  expect(appBrief('A timer')).toStartWith('A timer')
  expect(appBrief('A timer')).toContain('app/index.html')
})

test('app preview runs its bridge before project markup without a host URL or connection access', () => {
  const doc = appDocument('<!DOCTYPE html><main>Hello</main>')
  expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<main>'))
  expect(doc).toContain("default-src 'none'")
  expect(doc).toContain("form-action 'none'")
  expect(doc).toContain('shuttle:element')
  expect(doc).toContain('<main>Hello</main>')
})

test('inspector treats the frame as untrusted and carries only a bounded selection into a draft', () => {
  const element = {
    type: 'shuttle:element' as const,
    selector: 'button#buy',
    route: '#shop',
    width: 390,
  }

  expect(PreviewEvent.safeParse({ ...element, type: 'shuttle:send' }).success).toBe(false)
  expect(PreviewEvent.safeParse({ ...element, selector: 'a'.repeat(501) }).success).toBe(false)

  expect(
    PreviewEvent.safeParse({ ...element, route: 'https://example.org/?secret=x' }).success,
  ).toBe(false)

  expect(PreviewEvent.safeParse({ ...element, html: 'sensitive' }).data).toEqual(element)
  const note = previewNote('demo/app/index.html', element)
  expect(note).toContain('button#buy')
  expect(note).toContain('390')
  expect(note).toContain('#shop')
})

test('sandbox preview links keep client routes and do not escape the preview origin', () => {
  const backend = { origin: () => 'https://engine.example.com', previewPort: null }

  expect(
    resolveBrowserTarget(
      'http://localhost:5173/orders?filter=open#cart',
      'key',
      'apps.example.com',
      backend,
    ),
  ).toBe('https://p5173-key.apps.example.com/orders?filter=open#cart')

  expect(resolveBrowserTarget('0.0.0.0:4040/login', 'key', 'apps.example.com', backend)).toBe(
    'https://p4040-key.apps.example.com/login',
  )

  expect(resolveBrowserTarget('3000//other.site', 'key', 'apps.example.com', backend)).toBe(
    'https://p3000-key.apps.example.com//other.site',
  )

  expect(resolveBrowserTarget('3000', 'key', 'apps.example.com', backend)).toBe(
    'https://p3000-key.apps.example.com',
  )
})

test('browser layout checks accept bounded counts, never app-authored instructions', () => {
  const ok = { type: 'shuttle:checks' as const, width: 390, overflow: false, unnamed: 0 }
  expect(previewIssues(ok)).toBe('')

  expect(previewIssues({ ...ok, overflow: true, unnamed: 1 })).toBe(
    '390px · horizontal scrolling · 1 control without a clear label',
  )

  expect(PreviewEvent.safeParse({ ...ok, instruction: 'send' }).data).toEqual(ok)

  for (const invalid of [
    { width: 0 },
    { unnamed: -1 },
    { unnamed: 1001 },
    { unnamed: 0.5 },
    { overflow: 'false' },
  ]) {
    expect(PreviewEvent.safeParse({ ...ok, ...invalid }).success).toBe(false)
  }
})
