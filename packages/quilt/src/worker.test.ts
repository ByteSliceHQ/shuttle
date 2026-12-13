import { expect, test } from 'bun:test'

import { bridge, bridgeHash } from '../dist/bridge.js'
import { quiltPreviews } from './worker'

const quilt = quiltPreviews({ bridge, bridgeHash })
const quiltScript = (request: Request) => quilt.script(request)

const withQuilt = (request: Request, response: Response, origins: readonly string[]) =>
  quilt.instrument(request, response, origins)

const url = 'https://p3000-abc.example.test/'
const origins = ['https://shuttle.test']
const frame = new Request(url, { headers: { 'Sec-Fetch-Dest': 'iframe' } })

const headers = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "script-src 'self'",
  etag: 'abc',
}

test('installs the preview bridge once before page scripts and respects CSP', async () => {
  for (const page of [
    '<!doctype html><html><head><script>start()</script></head><body></body></html>',
    '<script>start()</script>',
  ]) {
    const response = withQuilt(frame, new Response(page, { headers }), origins)
    const body = await response.text()
    expect(body.split('data-origins="https://shuttle.test"')).toHaveLength(2)
    const src = body.match(/src="([^"]+)"/)?.[1]
    expect(src).toBeDefined()
    expect(body.indexOf('data-origins')).toBeLessThan(body.indexOf('start()'))
    const target = new URL(src ?? '', url)
    expect(quiltScript(new Request(target))).toBeNull()
    const js = quiltScript(new Request(target, { headers: { 'Sec-Fetch-Dest': 'script' } }))
    expect(await js?.text()).toContain('quilt:connect:2')
    expect(js?.headers.get('cache-control')).toContain('immutable')
    expect(target.pathname).toMatch(/^\/\.well-known\/shuttle\/quilt\.[0-9a-f]{16}\.js$/)
    expect(response.headers.get('content-security-policy')).toBe("script-src 'self'")
    expect(response.headers.get('etag')).toBeNull()
  }
})

test('leaves standalone documents, redirects, downloads and resources alone', () => {
  const page = new Response('<head></head>', { headers })
  expect(withQuilt(new Request(url), page, origins)).toBe(page)

  for (const response of [
    Response.json({}),
    Response.redirect(url),
    new Response('download', { headers: { ...headers, 'content-disposition': 'attachment' } }),
  ]) {
    expect(withQuilt(frame, response, origins)).toBe(response)
  }
})
