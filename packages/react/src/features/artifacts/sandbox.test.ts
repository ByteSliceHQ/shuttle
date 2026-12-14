import { describe, expect, test } from 'bun:test'

import {
  loopbackPreviewPort,
  patchOf,
  previewUrl,
  resolveBrowserTarget,
  workspaceFileOf,
} from './sandbox'

describe('resolveBrowserTarget', () => {
  const folderId = '9f0a7be4-4c4c-4bdc-8c3f-c9e93a7951db'
  const label = '9f0a7be4-4c4c-4bdc-8c3f-c9e93a7951db'

  test('rewrites bare ports and localhost URLs to the preview host', () => {
    const portSuffix = ''

    expect(resolveBrowserTarget('3000', folderId, 'localhost')).toBe(
      `http://p3000-${label}.localhost${portSuffix}`,
    )

    expect(resolveBrowserTarget('http://localhost:3000', folderId, 'localhost')).toBe(
      `http://p3000-${label}.localhost${portSuffix}`,
    )

    expect(resolveBrowserTarget('127.0.0.1:5173', folderId, 'localhost')).toBe(
      `http://p5173-${label}.localhost${portSuffix}`,
    )

    expect(resolveBrowserTarget('http://[::1]:8080/', folderId, 'localhost')).toBe(
      `http://p8080-${label}.localhost${portSuffix}`,
    )
  })

  test('keeps deep links on the sandbox origin', () => {
    expect(
      resolveBrowserTarget('http://localhost:3000/cart?q=1#total', folderId, 'localhost'),
    ).toBe(`http://p3000-${label}.localhost/cart?q=1#total`)
  })

  test('gives a port no address until the preview key is known', () => {
    expect(resolveBrowserTarget('3000', undefined, 'shuttle.codes')).toBe('')
    expect(resolveBrowserTarget('localhost:3000', undefined)).toBe('')
    expect(resolveBrowserTarget('http://127.0.0.1:5173/', '')).toBe('')
    expect(resolveBrowserTarget('https://example.com', undefined)).toBe('https://example.com')
  })

  test('leaves non-loopback URLs unchanged', () => {
    expect(resolveBrowserTarget('https://example.com', folderId)).toBe('https://example.com')
    expect(resolveBrowserTarget('example.com', folderId)).toBe('http://example.com')
  })

  test('loopbackPreviewPort parses common forms', () => {
    expect(loopbackPreviewPort('3000')).toBe(3000)
    expect(loopbackPreviewPort('localhost:3000')).toBe(3000)
    expect(loopbackPreviewPort('http://127.0.0.1:4000/path')).toBe(4000)
    expect(loopbackPreviewPort('https://example.com:443')).toBeNull()
  })
})

describe('previewUrl', () => {
  const folderId = 'df0984d0-45a3-497e-a51a-3d2fc170d3e6'

  test('uses a localhost subdomain when the app is opened on a loopback address', () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const url = new URL(previewUrl(4067, folderId, host))

      expect(url.hostname).toBe(`p4067-${folderId}.localhost`)
    }
  })

  test('keeps a real preview host', () => {
    expect(new URL(previewUrl(3000, folderId, 'preview.example.com')).hostname).toBe(
      `p3000-${folderId}.preview.example.com`,
    )
  })

  test('follows the backend it is given, and the port previews have of their own', () => {
    const backend = { origin: () => 'https://build.example.com', previewPort: null }

    expect(previewUrl(3000, folderId, undefined, backend)).toBe(
      `https://p3000-${folderId}.build.example.com`,
    )

    const local = { origin: () => 'http://127.0.0.1:5180', previewPort: '8790' }

    expect(previewUrl(3000, folderId, 'localhost', local)).toBe(
      `http://p3000-${folderId}.localhost:8790`,
    )
  })

  test('follows the page onto https, and stays on http on this machine', () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'window')

    Object.defineProperty(globalThis, 'window', {
      value: { location: { protocol: 'https:', hostname: 'app.shuttle.example', port: '' } },
      configurable: true,
      writable: true,
    })

    try {
      expect(previewUrl(3000, folderId, 'shuttle.example')).toBe(
        `https://p3000-${folderId}.shuttle.example`,
      )

      expect(new URL(previewUrl(3000, folderId, 'localhost')).protocol).toBe('http:')
    } finally {
      if (before === undefined) {
        Reflect.deleteProperty(globalThis, 'window')
      } else {
        Object.defineProperty(globalThis, 'window', before)
      }
    }
  })
})

describe('patchOf', () => {
  test("is the file's own patch when one file was asked about", () => {
    expect(patchOf({ source: 'sandbox', path: 'app/a.ts', diff: 'diff --git a b' })).toBe(
      'diff --git a b',
    )
  })

  test("joins every repository's patch when none was", () => {
    expect(
      patchOf({
        source: 'saved',
        diffs: [
          { cwd: '/workspace/app', name: 'app', diff: 'one' },
          { cwd: '/workspace/lib', name: 'lib', diff: 'two' },
        ],
      }),
    ).toBe('one\ntwo')

    expect(patchOf({ source: 'asleep', diffs: [] })).toBe('')
  })
})

describe('workspaceFileOf', () => {
  test('an HTML file named from its repository is a workspace file, and has no address', () => {
    expect(workspaceFileOf('site/index.html')).toBe('site/index.html')
    expect(workspaceFileOf(' shuttle/docs/page.htm ')).toBe('shuttle/docs/page.htm')
    expect(workspaceFileOf('file:my.site/index.html')).toBe('my.site/index.html')
    expect(resolveBrowserTarget('site/index.html', 'folder', 'localhost')).toBe('')
  })

  test('ports, hosts and addresses are not files', () => {
    for (const target of [
      '3000',
      'localhost/index.html',
      'localhost:3000/index.html',
      'example.com/index.html',
      'https://example.com/a.html',
      'index.html',
      'site/readme.md',
    ]) {
      expect(workspaceFileOf(target)).toBeNull()
    }
  })
})
