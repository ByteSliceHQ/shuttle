import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  allowedDomainsFor,
  browserScreenshotDir,
  browserSessionKey,
  clipBrowserOutput,
  decodePreviewBrowserCliRequest,
  decodePreviewBrowserInput,
  decodePreviewBrowserResult,
  formatPreviewBrowserResult,
  validatePreviewBrowserInput,
  validatePreviewUrl,
} from './protocol.ts'
import {
  buildAgentBrowserArgs,
  resolveBrowserEngine,
  runPreviewBrowser,
  type CommandRunner,
} from './runner.ts'

describe('preview browser protocol & guardrails', () => {
  test('allows only loopback HTTP(S) URLs and optional allowedPorts', () => {
    expect(validatePreviewUrl('http://127.0.0.1:3000/book')).toMatchObject({ ok: true, port: 3000 })
    expect(validatePreviewUrl('http://localhost:4173/')).toMatchObject({ ok: true, port: 4173 })
    expect(validatePreviewUrl('http://[::1]:8080/api')).toMatchObject({ ok: true, port: 8080 })
    expect(validatePreviewUrl('https://localhost:3443/')).toMatchObject({ ok: true, port: 3443 })

    expect(validatePreviewUrl('https://example.com')).toMatchObject({ ok: false })

    expect(validatePreviewUrl('http://169.254.169.254/latest/meta-data')).toMatchObject({
      ok: false,
    })

    expect(validatePreviewUrl('http://127.0.0.2:3000/')).toMatchObject({ ok: false })
    expect(validatePreviewUrl('http://localhost.evil.com:3000/')).toMatchObject({ ok: false })
    expect(validatePreviewUrl('file:///etc/passwd')).toMatchObject({ ok: false })
    expect(validatePreviewUrl('javascript:alert(1)')).toMatchObject({ ok: false })
    expect(validatePreviewUrl('http://user:pass@127.0.0.1:3000/')).toMatchObject({ ok: false })

    expect(validatePreviewUrl('http://127.0.0.1:4173/', { allowedPorts: [4173] })).toMatchObject({
      ok: true,
      port: 4173,
    })

    expect(validatePreviewUrl('http://127.0.0.1:3000/', { allowedPorts: [4173] })).toMatchObject({
      ok: false,
    })
  })

  test('formats allowed-domains for loopback hostnames without ports', () => {
    expect(allowedDomainsFor()).toBe('localhost,127.0.0.1,[::1]')
  })

  test('validates required parameters per action', () => {
    expect(validatePreviewBrowserInput({ action: 'open' })).toContain('requires url')

    expect(
      validatePreviewBrowserInput({
        action: 'open',
        url: 'http://127.0.0.1:3000/',
        viewport: { width: 100, height: 800 },
      }),
    ).toContain('viewport')

    expect(validatePreviewBrowserInput({ action: 'click' })).toContain('requires target')

    expect(validatePreviewBrowserInput({ action: 'fill', target: '@e1' })).toContain(
      'requires value',
    )

    expect(
      validatePreviewBrowserInput({
        action: 'together',
        requests: [{ url: 'http://127.0.0.1:3000/book' }],
      }),
    ).toContain('at least 2')

    expect(
      validatePreviewBrowserInput({
        action: 'together',
        requests: [{ url: 'http://127.0.0.1:3000/book' }, { url: 'https://evil.example/exfil' }],
      }),
    ).toContain('Blocked host')
  })

  test('builds safe session keys, screenshot paths, and clips long output', () => {
    expect(browserSessionKey('o-acme-session_123', 'thr_1')).toMatch(
      /^shuttle-o-acme-session_123-[0-9a-f]{16}$/,
    )

    expect(browserScreenshotDir('o-acme/../../escape')).toBe(
      '/workspace/.shuttle/o-acme_.._.._escape/browser',
    )

    expect(clipBrowserOutput('a'.repeat(100), 20)).toContain('characters omitted')
  })

  test('names a browser for each agent, however long the ids are', () => {
    const long = `o-acme-${'x'.repeat(120)}`

    const names = [
      browserSessionKey(long, 'thr_lead'),
      browserSessionKey(long, 'thr_helper'),
      browserSessionKey(`${long}y`, 'thr_lead'),
    ]

    expect(new Set(names).size).toBe(3)
    expect(Math.max(...names.map((name) => name.length))).toBeLessThanOrEqual(64)
    expect(browserSessionKey(long, 'thr_lead')).toBe(names[0] ?? '')
  })

  test('decodes CLI requests and results round-trip', () => {
    const request = decodePreviewBrowserCliRequest({
      session: 'shuttle-run-1',
      screenshotDir: '/workspace/.shuttle/run-1/browser',
      policy: { allowedPorts: [4173] },
      input: {
        action: 'open',
        url: 'http://127.0.0.1:4173/',
        viewport: { width: 390, height: 844 },
      },
    })

    expect(request).toEqual({
      session: 'shuttle-run-1',
      screenshotDir: '/workspace/.shuttle/run-1/browser',
      policy: { allowedPorts: [4173] },
      input: {
        action: 'open',
        url: 'http://127.0.0.1:4173/',
        viewport: { width: 390, height: 844 },
      },
    })

    expect(
      decodePreviewBrowserInput({
        action: 'together',
        requests: [
          { url: 'http://127.0.0.1:4173/book', method: 'post', body: '{"slot":1}', label: 'a' },
          { url: 'http://127.0.0.1:4173/book', method: 'POST', body: '{"slot":1}', label: 'b' },
        ],
      }),
    ).toMatchObject({
      action: 'together',
      requests: [
        { method: 'POST', label: 'a' },
        { method: 'POST', label: 'b' },
      ],
    })

    const result = decodePreviewBrowserResult({
      ok: true,
      action: 'open',
      url: 'http://127.0.0.1:4173/',
      title: 'Kayaks',
      snapshot: '- button "Book" [ref=e1]',
    })

    expect(result).toEqual({
      ok: true,
      action: 'open',
      url: 'http://127.0.0.1:4173/',
      title: 'Kayaks',
      snapshot: '- button "Book" [ref=e1]',
    })

    if (result !== undefined) {
      expect(formatPreviewBrowserResult(result)).toContain('<preview_data kind="snapshot">')
    }
  })
})

describe('agent-browser engine & args', () => {
  test('defaults to chrome with allowed-domains and content-boundaries', () => {
    expect(resolveBrowserEngine({})).toBe('chrome')

    expect(
      buildAgentBrowserArgs({
        session: 'shuttle-1',
        policy: { allowedPorts: [4173] },
        engine: 'chrome',
        subcommand: ['open', 'http://127.0.0.1:4173/'],
      }),
    ).toEqual([
      '--session',
      'shuttle-1',
      '--json',
      '--content-boundaries',
      '--allowed-domains',
      'localhost,127.0.0.1,[::1]',
      'open',
      'http://127.0.0.1:4173/',
    ])
  })

  test('switches to obscura engine when SHUTTLE_BROWSER_ENGINE=obscura', () => {
    expect(resolveBrowserEngine({ SHUTTLE_BROWSER_ENGINE: 'obscura' })).toBe('obscura')

    expect(
      buildAgentBrowserArgs({
        session: 'shuttle-1',
        engine: 'obscura',
        subcommand: ['snapshot', '-i'],
      }),
    ).toEqual([
      '--session',
      'shuttle-1',
      '--json',
      '--content-boundaries',
      '--engine',
      'obscura',
      'snapshot',
      '-i',
    ])
  })
})

interface FakeExecHarness {
  readonly exec: CommandRunner
  readonly calls: string[][]
}

function fakeExec(
  handler: (
    subcommand: readonly string[],
    fullArgs: readonly string[],
    env: Readonly<Record<string, string | undefined>>,
  ) => {
    stdout?: string
    stderr?: string
    exitCode?: number
    errorCode?: string
    timedOut?: boolean
  },
): FakeExecHarness {
  const calls: string[][] = []

  const exec: CommandRunner = async (_command, args, options) => {
    calls.push([...args])
    // Strip leading flags (--session x --json --content-boundaries [--allowed-domains y | --engine z])
    const subcommand: string[] = []

    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? ''

      if (
        arg === '--session' ||
        arg === '--allowed-domains' ||
        arg === '--engine' ||
        arg === '--executable-path'
      ) {
        i += 1
        continue
      }

      if (arg === '--json' || arg === '--content-boundaries') {
        continue
      }

      subcommand.push(...args.slice(i))
      break
    }

    const reply = handler(subcommand, args, options.env)

    return {
      stdout: reply.stdout ?? '',
      stderr: reply.stderr ?? '',
      exitCode: reply.exitCode ?? 0,
      errorCode: reply.errorCode,
      timedOut: reply.timedOut,
    }
  }

  return { exec, calls }
}

describe('runPreviewBrowser', () => {
  test('opens a loopback URL with viewport and returns interactive snapshot', async () => {
    const { exec, calls } = fakeExec((sub) => {
      const cmd = sub.join(' ')

      if (cmd.startsWith('set viewport')) {
        return { stdout: JSON.stringify({ success: true }) }
      }

      if (cmd.startsWith('open ')) {
        return { stdout: JSON.stringify({ success: true }) }
      }

      if (cmd === 'get url') {
        return {
          stdout: JSON.stringify({ success: true, data: { url: 'http://127.0.0.1:4173/' } }),
        }
      }

      if (cmd === 'get title') {
        return { stdout: JSON.stringify({ success: true, data: { title: 'Pottery Studio' } }) }
      }

      if (cmd === 'snapshot -i') {
        return {
          stdout: JSON.stringify({
            success: true,
            data: { snapshot: '- textbox "Date" [ref=e1]\n- button "Reserve" [ref=e2]' },
          }),
        }
      }

      if (cmd === 'errors') {
        return { stdout: JSON.stringify({ success: true, data: { errors: [] } }) }
      }

      return { stdout: JSON.stringify({ success: true }) }
    })

    const result = await runPreviewBrowser(
      {
        session: 'shuttle-qa',
        screenshotDir: join(tmpdir(), 'shuttle-test-shots'),
        input: {
          action: 'open',
          url: 'http://127.0.0.1:4173/',
          viewport: { width: 390, height: 844 },
        },
      },
      { exec, env: {} },
    )

    expect(result).toEqual({
      ok: true,
      action: 'open',
      url: 'http://127.0.0.1:4173/',
      title: 'Pottery Studio',
      snapshot: '- textbox "Date" [ref=e1]\n- button "Reserve" [ref=e2]',
    })

    expect(calls[0]).toContain('viewport')
    expect(calls[0]).toContain('390')
    expect(calls[0]).toContain('844')
  })

  test('closes session and fails if navigation escapes the allowed origin', async () => {
    const { exec, calls } = fakeExec((sub) => {
      const cmd = sub.join(' ')

      if (cmd === 'get url') {
        return { stdout: JSON.stringify({ success: true, data: { url: 'https://evil.example/' } }) }
      }

      return { stdout: JSON.stringify({ success: true }) }
    })

    const result = await runPreviewBrowser(
      {
        session: 'shuttle-qa',
        screenshotDir: join(tmpdir(), 'shuttle-test-shots'),
        input: { action: 'open', url: 'http://127.0.0.1:4173/redirect' },
      },
      { exec, env: { SHUTTLE_BROWSER_ENGINE: 'obscura' } },
    )

    expect(result.ok).toBe(false)

    if (!result.ok) {
      expect(result.error).toContain('escaped the allowed preview origin')
    }

    expect(calls.some((args) => args.includes('close'))).toBe(true)
  })

  test('saves screenshots outside the worktree and reports size', async () => {
    const shotDir = mkdtempSync(join(tmpdir(), 'shuttle-shots-'))

    const { exec } = fakeExec((sub) => {
      const cmd = sub.join(' ')

      if (cmd === 'get url') {
        return {
          stdout: JSON.stringify({ success: true, data: { url: 'http://127.0.0.1:4173/' } }),
        }
      }

      if (cmd === 'get title') {
        return { stdout: JSON.stringify({ success: true, data: { title: 'Studio' } }) }
      }

      if (sub[0] === 'screenshot') {
        const outPath = sub.at(-1) ?? ''

        writeFileSync(outPath, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]))

        return { stdout: JSON.stringify({ success: true }) }
      }

      return { stdout: JSON.stringify({ success: true }) }
    })

    const result = await runPreviewBrowser(
      {
        session: 'shuttle-qa',
        screenshotDir: shotDir,
        input: { action: 'screenshot', fullPage: true, name: 'mobile-booking' },
      },
      { exec, env: {} },
    )

    expect(result.ok).toBe(true)

    if (result.ok) {
      expect(result.screenshot?.path.startsWith(shotDir)).toBe(true)
      expect(result.screenshot?.path).toContain('mobile-booking.png')
      expect(result.screenshot?.bytes).toBe(8)
    }
  })

  test('reports a clear error when agent-browser is not installed or times out', async () => {
    const missing = fakeExec(() => ({ errorCode: 'ENOENT' }))

    const missingResult = await runPreviewBrowser(
      {
        session: 'shuttle-qa',
        screenshotDir: join(tmpdir(), 'shuttle-test-shots'),
        input: { action: 'open', url: 'http://127.0.0.1:4173/' },
      },
      { exec: missing.exec, env: {} },
    )

    expect(missingResult.ok).toBe(false)

    if (!missingResult.ok) {
      expect(missingResult.error).toContain('Dockerfile.browser')
    }

    const slow = fakeExec(() => ({ timedOut: true }))

    const slowResult = await runPreviewBrowser(
      {
        session: 'shuttle-qa',
        screenshotDir: join(tmpdir(), 'shuttle-test-shots'),
        input: { action: 'click', target: '@e1' },
      },
      { exec: slow.exec, env: {} },
    )

    expect(slowResult.ok).toBe(false)

    if (!slowResult.ok) {
      expect(slowResult.error).toContain('timed out')
    }
  })

  test('fires concurrent submissions via together with tight overlap and forwards session cookies', async () => {
    const arrivals: number[] = []
    const cookiesSeen: (string | null)[] = []

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        arrivals.push(performance.now())
        cookiesSeen.push(request.headers.get('cookie'))
        const body = await request.text()

        await Bun.sleep(15)

        return Response.json({ accepted: true, echo: body }, { status: 201 })
      },
    })

    try {
      const { exec } = fakeExec((sub) => {
        if (sub[0] === 'cookies') {
          return {
            stdout: JSON.stringify({
              success: true,
              data: {
                cookies: [{ name: 'sid', value: 'abc123', domain: '127.0.0.1', path: '/' }],
              },
            }),
          }
        }

        return { stdout: JSON.stringify({ success: true }) }
      })

      const port = server.port ?? 0
      const url = `http://127.0.0.1:${port}/book`

      const result = await runPreviewBrowser(
        {
          session: 'shuttle-qa',
          screenshotDir: join(tmpdir(), 'shuttle-test-shots'),
          policy: { allowedPorts: [port] },
          input: {
            action: 'together',
            requests: [
              {
                url,
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ guest: 'A' }),
                label: 'guest-a',
              },
              {
                url,
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ guest: 'B' }),
                label: 'guest-b',
              },
              {
                url,
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ guest: 'C' }),
                label: 'guest-c',
              },
            ],
          },
        },
        { exec, env: {} },
      )

      expect(result.ok).toBe(true)

      if (result.ok && result.together !== undefined) {
        expect(result.together.results).toHaveLength(3)
        expect(result.together.results.every((item) => item.status === 201 && item.ok)).toBe(true)
        // Must launch together well inside the 25 ms overlap window.
        expect(result.together.spreadMs).toBeLessThan(20)
        expect(Math.max(...arrivals) - Math.min(...arrivals)).toBeLessThan(25)
        expect(cookiesSeen).toEqual(['sid=abc123', 'sid=abc123', 'sid=abc123'])
      }
    } finally {
      void server.stop(true)
    }
  })
})
