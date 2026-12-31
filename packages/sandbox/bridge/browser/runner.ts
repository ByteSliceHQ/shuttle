/**
 * Runs unattended preview browser actions inside the sandbox by driving `agent-browser` (with a
 * pluggable engine: Chromium/chrome-headless-shell by default, or Obscura via
 * `SHUTTLE_BROWSER_ENGINE=obscura`) plus concurrent loopback HTTP bursts for `together`.
 *
 * Used directly by Shuttle's stdio MCP server (`bridge/mcp.ts`) for vendor agents and via
 * `browser/cli.ts` for Shuttle's native agents — one implementation, one security boundary.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import {
  arrayField,
  booleanField,
  isJsonArray,
  isJsonObject,
  isString,
  objectField,
  parseJson,
  stringField,
  type JsonValue,
} from '../json.ts'
import {
  allowedDomainsFor,
  clipBrowserOutput,
  PREVIEW_BROWSER_DEFAULT_TIMEOUT_MS,
  PREVIEW_BROWSER_MAX_TOGETHER_BODY_CHARS,
  PREVIEW_BROWSER_SCREENSHOT_MAX_BYTES,
  validatePreviewBrowserInput,
  validatePreviewUrl,
  type PreviewBrowserCliRequest,
  type PreviewBrowserEngine,
  type PreviewBrowserPolicy,
  type PreviewBrowserResult,
  type PreviewBrowserTogetherItem,
} from './protocol.ts'

export interface CommandRunResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly errorCode?: string
  readonly timedOut?: boolean
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: {
    readonly env: Readonly<Record<string, string | undefined>>
    readonly timeoutMs: number
    readonly signal?: AbortSignal
  },
) => Promise<CommandRunResult>

export type PreviewFetch = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface PreviewBrowserRunnerDeps {
  readonly exec?: CommandRunner
  readonly fetch?: PreviewFetch
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly signal?: AbortSignal
}

const MISSING_BINARY_ERROR =
  'Headless browser is not installed in this sandbox image (agent-browser was not found on PATH). Use a browser-enabled sandbox image (packages/sandbox/Dockerfile.browser) or install agent-browser locally.'

/** Resolves which underlying browser engine `agent-browser` drives. */
export function resolveBrowserEngine(
  env: Readonly<Record<string, string | undefined>>,
): PreviewBrowserEngine {
  return env.SHUTTLE_BROWSER_ENGINE?.trim().toLowerCase() === 'obscura' ? 'obscura' : 'chrome'
}

/** Builds the `agent-browser` CLI arguments with Shuttle's mandatory containment flags. */
export function buildAgentBrowserArgs(options: {
  readonly session: string
  readonly policy?: PreviewBrowserPolicy
  readonly engine: PreviewBrowserEngine
  readonly executablePath?: string
  readonly subcommand: readonly string[]
}): string[] {
  const args: string[] = ['--session', options.session, '--json', '--content-boundaries']

  if (options.engine === 'obscura') {
    args.push('--engine', 'obscura')
  } else {
    // Chromium's network controls enforce domain allowlisting on navigations, subresources,
    // WebSockets and EventSource, and disable WebRTC.
    args.push('--allowed-domains', allowedDomainsFor(options.policy))

    if (options.executablePath !== undefined && options.executablePath !== '') {
      args.push('--executable-path', options.executablePath)
    }
  }

  args.push(...options.subcommand)

  return args
}

function defaultExec(
  command: string,
  args: readonly string[],
  options: {
    readonly env: Readonly<Record<string, string | undefined>>
    readonly timeoutMs: number
    readonly signal?: AbortSignal
  },
): Promise<CommandRunResult> {
  return new Promise<CommandRunResult>((resolve) => {
    const child = spawn(command, [...args], {
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let killTimer: ReturnType<typeof setTimeout> | undefined

    const terminate = () => {
      if (child.killed) {
        return
      }

      child.kill('SIGTERM')

      killTimer = setTimeout(() => {
        if (!child.killed) {
          child.kill('SIGKILL')
        }
      }, 2_000)
    }

    const timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, options.timeoutMs)

    const onAbort = () => terminate()

    options.signal?.addEventListener('abort', onAbort, { once: true })

    const finish = (result: CommandRunResult) => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)

      if (killTimer !== undefined) {
        clearTimeout(killTimer)
      }

      options.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')

    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })

    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    child.on('error', (cause: NodeJS.ErrnoException) => {
      finish({
        stdout,
        stderr: stderr === '' ? cause.message : stderr,
        exitCode: null,
        errorCode: cause.code,
      })
    })

    child.on('close', (exitCode) => {
      finish({ stdout, stderr, exitCode, timedOut })
    })
  })
}

interface ParsedAgentBrowserReply {
  readonly ok: boolean
  readonly data?: JsonValue
  readonly text: string
  readonly error?: string
}

/** Extracts text or structured payload from `agent-browser --json` output. */
function extractText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) {
    return ''
  }

  if (isString(value)) {
    return value
  }

  if (isJsonObject(value)) {
    for (const key of ['snapshot', 'text', 'url', 'title', 'output', 'result']) {
      const candidate = stringField(value, key)

      if (candidate !== undefined) {
        return candidate
      }
    }

    const entries =
      arrayField(value, 'messages') ?? arrayField(value, 'errors') ?? arrayField(value, 'requests')

    if (entries !== undefined) {
      return entries.length === 0 ? '' : JSON.stringify(entries, null, 2)
    }

    return JSON.stringify(value, null, 2)
  }

  if (isJsonArray(value)) {
    return value.length === 0 ? '' : JSON.stringify(value, null, 2)
  }

  return JSON.stringify(value)
}

function parseAgentBrowserReply(result: CommandRunResult): ParsedAgentBrowserReply {
  if (result.errorCode === 'ENOENT') {
    return { ok: false, text: '', error: MISSING_BINARY_ERROR }
  }

  if (result.timedOut === true) {
    return { ok: false, text: '', error: 'Headless browser action timed out.' }
  }

  const trimmed = result.stdout.trim()
  const parsed = trimmed === '' ? undefined : parseJson(trimmed)

  if (parsed !== undefined && isJsonObject(parsed)) {
    const success = booleanField(parsed, 'success')
    const error = stringField(parsed, 'error')

    if (success === false || error !== undefined) {
      return {
        ok: false,
        data: parsed.data,
        text: '',
        error: error ?? (result.stderr.trim() || 'Headless browser command failed.'),
      }
    }

    const data = parsed.data ?? parsed

    return { ok: true, data, text: extractText(data) }
  }

  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || trimmed || `exit code ${String(result.exitCode)}`

    return { ok: false, text: '', error: `Headless browser command failed: ${detail}` }
  }

  return { ok: true, text: trimmed }
}

function screenshotFilename(name: string | undefined): string {
  const base = (name ?? '')
    .trim()
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .replace(/\.png$/i, '')

  const stamp = Date.now()
  const suffix = crypto.randomUUID().slice(0, 8)

  return base === '' ? `${stamp}-${suffix}.png` : `${stamp}-${base.slice(0, 60)}.png`
}

interface CookieRecord {
  readonly name: string
  readonly value: string
  readonly domain?: string
  readonly path?: string
}

function extractCookies(value: JsonValue | undefined): CookieRecord[] {
  const raw: readonly JsonValue[] = isJsonArray(value)
    ? value
    : isJsonObject(value)
      ? (arrayField(value, 'cookies') ?? [])
      : []

  const cookies: CookieRecord[] = []

  for (const entry of raw) {
    if (!isJsonObject(entry)) {
      continue
    }

    const name = stringField(entry, 'name')
    const cookieValue = stringField(entry, 'value')

    if (name !== undefined && name !== '' && cookieValue !== undefined) {
      cookies.push({
        name,
        value: cookieValue,
        domain: stringField(entry, 'domain'),
        path: stringField(entry, 'path'),
      })
    }
  }

  return cookies
}

function cookieHeaderFor(url: URL, cookies: readonly CookieRecord[]): string | undefined {
  const matching = cookies.filter((cookie) => {
    if (cookie.domain !== undefined && cookie.domain !== '') {
      const normalized = cookie.domain.replace(/^\./, '').toLowerCase()
      const host = url.hostname.toLowerCase()

      if (host !== normalized && !host.endsWith(`.${normalized}`)) {
        return false
      }
    }

    if (cookie.path !== undefined && cookie.path !== '' && !url.pathname.startsWith(cookie.path)) {
      return false
    }

    return true
  })

  return matching.length === 0
    ? undefined
    : matching.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ')
}

function hasHeader(headers: Readonly<Record<string, string>> | undefined, name: string): boolean {
  if (headers === undefined) {
    return false
  }

  const lower = name.toLowerCase()

  return Object.keys(headers).some((key) => key.toLowerCase() === lower)
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type OkBrowserResult = Mutable<Extract<PreviewBrowserResult, { ok: true }>>

interface PageMeta {
  url?: string
  title?: string
}

/**
 * Executes one `browse_preview` action in the sandbox with Shuttle's loopback-only guardrails.
 */
export async function runPreviewBrowser(
  request: PreviewBrowserCliRequest,
  deps: PreviewBrowserRunnerDeps = {},
): Promise<PreviewBrowserResult> {
  const { input, policy, session, screenshotDir } = request
  const timeoutMs = request.timeoutMs ?? PREVIEW_BROWSER_DEFAULT_TIMEOUT_MS
  const exec = deps.exec ?? defaultExec
  const fetchFn: PreviewFetch = deps.fetch ?? ((target, init) => fetch(target, init))
  const env = deps.env ?? process.env
  const engine = resolveBrowserEngine(env)

  const executablePath =
    env.SHUTTLE_BROWSER_EXECUTABLE?.trim() ?? env.AGENT_BROWSER_EXECUTABLE_PATH?.trim()

  const binary = env.SHUTTLE_AGENT_BROWSER_BIN?.trim() || 'agent-browser'

  const refusal = validatePreviewBrowserInput(input, policy)

  if (refusal !== null) {
    return { ok: false, action: input.action, error: refusal }
  }

  const childEnv: Record<string, string | undefined> =
    engine === 'obscura' ? { ...env, OBSCURA_ALLOW_PRIVATE_NETWORK: '1' } : { ...env }

  const runCli = async (subcommand: readonly string[]): Promise<ParsedAgentBrowserReply> => {
    const args = buildAgentBrowserArgs({
      session,
      policy,
      engine,
      executablePath,
      subcommand,
    })

    const res = await exec(binary, args, { env: childEnv, timeoutMs, signal: deps.signal })

    return parseAgentBrowserReply(res)
  }

  const readUrlAndTitle = async (): Promise<PageMeta> => {
    const [urlReply, titleReply] = await Promise.all([
      runCli(['get', 'url']),
      runCli(['get', 'title']),
    ])

    const url = urlReply.ok && urlReply.text.trim() !== '' ? urlReply.text.trim() : undefined

    const title =
      titleReply.ok && titleReply.text.trim() !== '' ? titleReply.text.trim() : undefined

    const meta: PageMeta = {}

    if (url !== undefined) {
      meta.url = url
    }

    if (title !== undefined) {
      meta.title = title
    }

    return meta
  }

  /**
   * Defense-in-depth for non-Chromium engines (such as Obscura) that do not enforce
   * `--allowed-domains` natively: if a redirect or click ever left loopback, close the session
   * immediately and refuse to return page data.
   */
  const enforceCurrentOrigin = async (currentUrl: string | undefined): Promise<string | null> => {
    if (currentUrl === undefined || currentUrl === '' || currentUrl === 'about:blank') {
      return null
    }

    const checked = validatePreviewUrl(currentUrl, policy)

    if (checked.ok) {
      return null
    }

    await runCli(['close']).catch(() => {})

    return `Navigation escaped the allowed preview origin (${currentUrl}). The browser session was closed. ${checked.error}`
  }

  switch (input.action) {
    case 'open': {
      const targetUrl = input.url ?? ''

      if (input.viewport !== undefined) {
        const resized = await runCli([
          'set',
          'viewport',
          String(input.viewport.width),
          String(input.viewport.height),
        ])

        if (!resized.ok) {
          return { ok: false, action: 'open', error: resized.error ?? 'Could not set viewport.' }
        }
      }

      const opened = await runCli(['open', targetUrl])

      if (!opened.ok) {
        return { ok: false, action: 'open', error: opened.error ?? `Could not open ${targetUrl}.` }
      }

      const meta = await readUrlAndTitle()
      const escaped = await enforceCurrentOrigin(meta.url)

      if (escaped !== null) {
        return { ok: false, action: 'open', error: escaped }
      }

      const [snap, errs] = await Promise.all([runCli(['snapshot', '-i']), runCli(['errors'])])
      const result: OkBrowserResult = { ok: true, action: 'open', ...meta }

      if (snap.ok && snap.text !== '') {
        result.snapshot = clipBrowserOutput(snap.text)
      }

      if (errs.ok && errs.text !== '') {
        result.errors = clipBrowserOutput(errs.text)
      }

      return result
    }

    case 'read': {
      const what = input.what ?? 'snapshot'
      const meta = await readUrlAndTitle()
      const escaped = await enforceCurrentOrigin(meta.url)

      if (escaped !== null) {
        return { ok: false, action: 'read', error: escaped }
      }

      if (what === 'snapshot') {
        const snap = await runCli(['snapshot', '-i'])

        if (!snap.ok) {
          return { ok: false, action: 'read', error: snap.error ?? 'Could not read snapshot.' }
        }

        return { ok: true, action: 'read', ...meta, snapshot: clipBrowserOutput(snap.text) }
      }

      if (what === 'text') {
        const selector =
          input.target !== undefined && input.target.trim() !== '' ? input.target.trim() : 'body'

        const got = await runCli(['get', 'text', selector])

        if (!got.ok) {
          return { ok: false, action: 'read', error: got.error ?? 'Could not read page text.' }
        }

        return { ok: true, action: 'read', ...meta, text: clipBrowserOutput(got.text) }
      }

      if (what === 'console') {
        const [consoleReply, errorsReply] = await Promise.all([
          runCli(['console']),
          runCli(['errors']),
        ])

        if (!consoleReply.ok && !errorsReply.ok) {
          return {
            ok: false,
            action: 'read',
            error: consoleReply.error ?? errorsReply.error ?? 'Could not read console logs.',
          }
        }

        const result: OkBrowserResult = { ok: true, action: 'read', ...meta }

        if (consoleReply.ok) {
          result.console = clipBrowserOutput(consoleReply.text)
        }

        if (errorsReply.ok) {
          result.errors = clipBrowserOutput(errorsReply.text)
        }

        return result
      }

      if (what === 'network') {
        const net = await runCli(['network', 'requests'])

        if (!net.ok) {
          return {
            ok: false,
            action: 'read',
            error: net.error ?? 'Could not read network requests.',
          }
        }

        return { ok: true, action: 'read', ...meta, network: clipBrowserOutput(net.text) }
      }

      // what === 'all'
      const [snap, consoleReply, errorsReply, net] = await Promise.all([
        runCli(['snapshot', '-i']),
        runCli(['console']),
        runCli(['errors']),
        runCli(['network', 'requests']),
      ])

      if (!snap.ok && !consoleReply.ok && !errorsReply.ok && !net.ok) {
        return { ok: false, action: 'read', error: snap.error ?? 'Could not inspect page.' }
      }

      const result: OkBrowserResult = { ok: true, action: 'read', ...meta }

      if (snap.ok && snap.text !== '') {
        result.snapshot = clipBrowserOutput(snap.text)
      }

      if (consoleReply.ok && consoleReply.text !== '') {
        result.console = clipBrowserOutput(consoleReply.text)
      }

      if (errorsReply.ok && errorsReply.text !== '') {
        result.errors = clipBrowserOutput(errorsReply.text)
      }

      if (net.ok && net.text !== '') {
        result.network = clipBrowserOutput(net.text)
      }

      return result
    }

    case 'click': {
      const target = input.target?.trim() ?? ''
      const clicked = await runCli(['click', target])

      if (!clicked.ok) {
        return { ok: false, action: 'click', error: clicked.error ?? `Could not click ${target}.` }
      }

      const meta = await readUrlAndTitle()
      const escaped = await enforceCurrentOrigin(meta.url)

      if (escaped !== null) {
        return { ok: false, action: 'click', error: escaped }
      }

      const [snap, errs] = await Promise.all([runCli(['snapshot', '-i']), runCli(['errors'])])
      const result: OkBrowserResult = { ok: true, action: 'click', ...meta }

      if (snap.ok && snap.text !== '') {
        result.snapshot = clipBrowserOutput(snap.text)
      }

      if (errs.ok && errs.text !== '') {
        result.errors = clipBrowserOutput(errs.text)
      }

      return result
    }

    case 'fill': {
      const target = input.target?.trim() ?? ''
      const fillValue = input.value ?? ''
      const filled = await runCli(['fill', target, fillValue])

      if (!filled.ok) {
        return { ok: false, action: 'fill', error: filled.error ?? `Could not fill ${target}.` }
      }

      const [meta, errs] = await Promise.all([readUrlAndTitle(), runCli(['errors'])])
      const result: OkBrowserResult = { ok: true, action: 'fill', ...meta }

      if (errs.ok && errs.text !== '') {
        result.errors = clipBrowserOutput(errs.text)
      }

      return result
    }

    case 'screenshot': {
      const meta = await readUrlAndTitle()
      const escaped = await enforceCurrentOrigin(meta.url)

      if (escaped !== null) {
        return { ok: false, action: 'screenshot', error: escaped }
      }

      mkdirSync(screenshotDir, { recursive: true })
      const outputPath = join(screenshotDir, screenshotFilename(input.name))

      const subcommand = ['screenshot']

      if (input.fullPage === true) {
        subcommand.push('--full')
      }

      if (input.target !== undefined && input.target.trim() !== '') {
        subcommand.push(input.target.trim())
      }

      subcommand.push(outputPath)

      const shot = await runCli(subcommand)

      if (!shot.ok) {
        return {
          ok: false,
          action: 'screenshot',
          error: shot.error ?? 'Could not capture screenshot.',
        }
      }

      let bytes = 0

      try {
        bytes = statSync(outputPath).size
      } catch {
        return {
          ok: false,
          action: 'screenshot',
          error: `Screenshot command succeeded, but no file was written at ${outputPath}.`,
        }
      }

      if (bytes === 0) {
        return {
          ok: false,
          action: 'screenshot',
          error: `Screenshot file at ${outputPath} is empty.`,
        }
      }

      const result: OkBrowserResult = {
        ok: true,
        action: 'screenshot',
        ...meta,
        screenshot: { path: outputPath, bytes },
      }

      if (bytes > PREVIEW_BROWSER_SCREENSHOT_MAX_BYTES) {
        result.note = `Screenshot saved at ${outputPath} (${bytes} bytes, larger than the ${PREVIEW_BROWSER_SCREENSHOT_MAX_BYTES}-byte inline limit).`
      }

      return result
    }

    case 'together': {
      const submissions = input.requests ?? []

      // Best-effort cookie read so authenticated browser sessions carry into concurrent requests.
      const cookieFallback: ParsedAgentBrowserReply = { ok: false, text: '' }
      const cookieReply = await runCli(['cookies']).catch(() => cookieFallback)
      const cookies = cookieReply.ok ? extractCookies(cookieReply.data) : []

      const prepared = submissions.map((req, index) => {
        const parsed = new URL(req.url.trim())
        const method = req.method ?? 'POST'
        const headers = new Headers(req.headers)

        if (!hasHeader(req.headers, 'cookie')) {
          const cookieHeader = cookieHeaderFor(parsed, cookies)

          if (cookieHeader !== undefined) {
            headers.set('cookie', cookieHeader)
          }
        }

        return { index, label: req.label, url: parsed.toString(), method, headers, body: req.body }
      })

      const originMs = performance.now()

      const results: PreviewBrowserTogetherItem[] = await Promise.all(
        prepared.map(async (item): Promise<PreviewBrowserTogetherItem> => {
          const startedAtMs = performance.now() - originMs
          const started = performance.now()

          try {
            const timeoutSignal = AbortSignal.timeout(timeoutMs)

            const combinedSignal =
              deps.signal === undefined
                ? timeoutSignal
                : AbortSignal.any([deps.signal, timeoutSignal])

            const response = await fetchFn(item.url, {
              method: item.method,
              headers: item.headers,
              body: item.method === 'GET' || item.body === undefined ? undefined : item.body,
              // Never follow redirects off-origin automatically.
              redirect: 'manual',
              signal: combinedSignal,
            })

            const rawBody = await response.text().catch(() => '')
            const location = response.headers.get('location') ?? undefined
            const durationMs = performance.now() - started

            const entry: Mutable<PreviewBrowserTogetherItem> = {
              index: item.index,
              url: item.url,
              method: item.method,
              status: response.status,
              ok: response.ok,
              startedAtMs,
              durationMs,
            }

            if (item.label !== undefined) {
              entry.label = item.label
            }

            if (location !== undefined) {
              entry.location = location
            }

            if (rawBody !== '') {
              entry.body = clipBrowserOutput(rawBody, PREVIEW_BROWSER_MAX_TOGETHER_BODY_CHARS)
            }

            return entry
          } catch (cause) {
            const entry: Mutable<PreviewBrowserTogetherItem> = {
              index: item.index,
              url: item.url,
              method: item.method,
              status: null,
              ok: false,
              startedAtMs,
              durationMs: performance.now() - started,
              error: cause instanceof Error ? cause.message : String(cause),
            }

            if (item.label !== undefined) {
              entry.label = item.label
            }

            return entry
          }
        }),
      )

      const starts = results.map((item) => item.startedAtMs)
      const spreadMs = starts.length === 0 ? 0 : Math.max(...starts) - Math.min(...starts)

      return {
        ok: true,
        action: 'together',
        together: { spreadMs, results },
      }
    }

    case 'close': {
      const closed = await runCli(['close'])

      if (!closed.ok && closed.error === MISSING_BINARY_ERROR) {
        return { ok: false, action: 'close', error: MISSING_BINARY_ERROR }
      }

      return { ok: true, action: 'close', note: 'Browser session closed.' }
    }
  }
}

/** Reads `object` from a JSON value when present; helper for tests and callers. */
export function hasScreenshotPayload(value: JsonValue | undefined): boolean {
  return isJsonObject(value) && objectField(value, 'screenshot') !== undefined
}
