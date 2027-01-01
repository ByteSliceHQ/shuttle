/**
 * What the Worker, MCP server and `shuttle-browser` runner say to each other. Nothing here
 * touches Node, so the Worker and engine can import it directly. It decodes with hand-written
 * guards from `../json.ts`, not a schema library, because the bridge runs where no
 * `node_modules` exist.
 */
import { shortHash } from '../hash.ts'
import {
  arrayField,
  booleanField,
  isJsonObject,
  isNumber,
  isString,
  numberField,
  objectField,
  stringField,
  type JsonValue,
} from '../json.ts'

/** The name of Shuttle's unattended preview browser tool, for native and vendor agents alike. */
export const SHUTTLE_BROWSE_PREVIEW = 'browse_preview'

/** Path of the bundled preview browser CLI entry point inside the sandbox. */
export const PREVIEW_BROWSER_CLI_PATH = '/opt/shuttle-bridge/browser/cli.ts'

/** Environment variable carrying the JSON request when invoked from `sandbox.exec`. */
export const PREVIEW_BROWSER_REQUEST_ENV = 'SHUTTLE_BROWSER_REQUEST'

/** Default per-action timeout, in milliseconds. */
export const PREVIEW_BROWSER_DEFAULT_TIMEOUT_MS = 30_000

/** Maximum timeout a caller may request, in milliseconds. */
export const PREVIEW_BROWSER_MAX_TIMEOUT_MS = 120_000

/** Maximum characters kept per text field returned from a page. */
export const PREVIEW_BROWSER_MAX_OUTPUT_CHARS = 32_000

/** Maximum characters kept per response body in a `together` burst. */
export const PREVIEW_BROWSER_MAX_TOGETHER_BODY_CHARS = 4_000

/** Maximum concurrent submissions in a single `together` call. */
export const PREVIEW_BROWSER_MAX_CONCURRENT = 10

/** Maximum screenshot file size embedded or returned to an agent, in bytes. */
export const PREVIEW_BROWSER_SCREENSHOT_MAX_BYTES = 4 * 1024 * 1024

/** Loopback hostnames the preview browser is ever allowed to reach. */
export const PREVIEW_BROWSER_LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']

export const PREVIEW_BROWSER_ENGINES = ['chrome', 'obscura'] as const
export type PreviewBrowserEngine = (typeof PREVIEW_BROWSER_ENGINES)[number]

export const PREVIEW_BROWSER_ACTIONS = [
  'open',
  'read',
  'click',
  'fill',
  'screenshot',
  'together',
  'close',
] as const
export type PreviewBrowserAction = (typeof PREVIEW_BROWSER_ACTIONS)[number]

export const PREVIEW_BROWSER_READ_WHATS = ['snapshot', 'text', 'console', 'network', 'all'] as const
export type PreviewBrowserReadWhat = (typeof PREVIEW_BROWSER_READ_WHATS)[number]

export const PREVIEW_BROWSER_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type PreviewBrowserMethod = (typeof PREVIEW_BROWSER_METHODS)[number]

/**
 * Policy controlling which loopback ports a session's unattended browser may reach.
 * External hosts and non-HTTP(S) schemes are always refused.
 */
export interface PreviewBrowserPolicy {
  /**
   * When set and non-empty, only these loopback ports may be visited or submitted to.
   * Left out, any valid loopback port (1..65535) is allowed.
   */
  readonly allowedPorts?: readonly number[]
}

export interface PreviewBrowserViewport {
  readonly width: number
  readonly height: number
}

export interface PreviewBrowserSubmission {
  readonly url: string
  readonly method?: PreviewBrowserMethod
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
  readonly label?: string
}

/**
 * One flat object for every action: model providers refuse a tool whose input is a union at the
 * top. {@link validatePreviewBrowserInput} checks that the fields for `action` are present.
 */
export interface PreviewBrowserInput {
  readonly action: PreviewBrowserAction
  readonly url?: string
  readonly viewport?: PreviewBrowserViewport
  readonly what?: PreviewBrowserReadWhat
  readonly target?: string
  readonly value?: string
  readonly fullPage?: boolean
  readonly name?: string
  readonly requests?: readonly PreviewBrowserSubmission[]
}

export interface PreviewBrowserCliRequest {
  readonly session: string
  readonly screenshotDir: string
  readonly input: PreviewBrowserInput
  readonly policy?: PreviewBrowserPolicy
  readonly timeoutMs?: number
}

export interface PreviewBrowserTogetherItem {
  readonly index: number
  readonly label?: string
  readonly url: string
  readonly method: PreviewBrowserMethod
  readonly status: number | null
  readonly ok: boolean
  readonly startedAtMs: number
  readonly durationMs: number
  readonly location?: string
  readonly body?: string
  readonly error?: string
}

export type PreviewBrowserResult =
  | {
      readonly ok: true
      readonly action: PreviewBrowserAction
      readonly url?: string
      readonly title?: string
      readonly snapshot?: string
      readonly text?: string
      readonly console?: string
      readonly errors?: string
      readonly network?: string
      readonly screenshot?: { readonly path: string; readonly bytes: number }
      readonly together?: {
        readonly spreadMs: number
        readonly results: readonly PreviewBrowserTogetherItem[]
      }
      readonly note?: string
    }
  | {
      readonly ok: false
      readonly action?: PreviewBrowserAction
      readonly error: string
    }

function isPreviewBrowserAction(value: string | undefined): value is PreviewBrowserAction {
  return PREVIEW_BROWSER_ACTIONS.some((action) => action === value)
}

function isPreviewBrowserReadWhat(value: string | undefined): value is PreviewBrowserReadWhat {
  return PREVIEW_BROWSER_READ_WHATS.some((what) => what === value)
}

function isPreviewBrowserMethod(value: string | undefined): value is PreviewBrowserMethod {
  return PREVIEW_BROWSER_METHODS.some((method) => method === value)
}

/** Whether `port` is a valid TCP port number. */
export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65_535
}

/**
 * The `agent-browser --session` name of one agent's browser. Agents of a session work at the same
 * time in one sandbox, so each thread has a browser of its own: sharing one, an agent would act on
 * the page another had just opened. The hash keeps the two ids apart however long they are, and
 * the name short enough for the socket `agent-browser` names after it.
 */
export function browserSessionKey(runId: string, threadId: string): string {
  const cleaned = runId.replaceAll(/[^A-Za-z0-9_-]/g, '-').slice(0, 32)

  return `shuttle-${cleaned === '' ? 'session' : cleaned}-${shortHash(`${runId}\n${threadId}`)}`
}

/** Where a session's unattended browser stores screenshots: beside the worktree, never inside it. */
export function browserScreenshotDir(runId: string): string {
  const cleaned = runId.replaceAll(/[^A-Za-z0-9._-]/g, '_')

  return `/workspace/.shuttle/${cleaned === '' ? 'session' : cleaned}/browser`
}

/** Clips long page text in the middle so a huge DOM never swamps the model's context. */
export function clipBrowserOutput(
  text: string,
  maxChars: number = PREVIEW_BROWSER_MAX_OUTPUT_CHARS,
): string {
  if (text.length <= maxChars) {
    return text
  }

  const half = Math.floor(maxChars / 2)
  const dropped = text.length - half * 2

  return `${text.slice(0, half)}\n… ${dropped} characters omitted …\n${text.slice(-half)}`
}

export type PreviewUrlCheck =
  | { readonly ok: true; readonly url: URL; readonly port: number }
  | { readonly ok: false; readonly error: string }

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()

  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

/**
 * Checks that `rawUrl` targets only the sandbox's own loopback preview (and one of
 * `policy.allowedPorts` when restricted). Blocks external domains, non-HTTP(S) schemes and
 * embedded credentials.
 */
export function validatePreviewUrl(rawUrl: string, policy?: PreviewBrowserPolicy): PreviewUrlCheck {
  const trimmed = rawUrl.trim()

  if (trimmed === '') {
    return { ok: false, error: 'Give a loopback preview URL such as http://127.0.0.1:3000/.' }
  }

  let parsed: URL

  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: `"${trimmed}" is not a valid URL.` }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Blocked URL scheme "${parsed.protocol}": only http:// and https:// loopback previews are allowed.`,
    }
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'Preview URLs must not contain embedded credentials.' }
  }

  if (!isLoopbackHost(parsed.hostname)) {
    return {
      ok: false,
      error: `Blocked host "${parsed.hostname}": browse_preview may only reach loopback preview addresses (localhost, 127.0.0.1, [::1]).`,
    }
  }

  const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port)

  if (!isValidPort(port)) {
    return { ok: false, error: `Invalid port in preview URL "${trimmed}".` }
  }

  const allowed = policy?.allowedPorts

  if (allowed !== undefined && allowed.length > 0 && !allowed.includes(port)) {
    return {
      ok: false,
      error: `Blocked port ${port}: this session may only browse preview port(s) ${allowed.join(', ')}.`,
    }
  }

  return { ok: true, url: parsed, port }
}

/**
 * Value passed to `agent-browser --allowed-domains`: restricts navigations, subresources,
 * WebSockets and EventSource streams to loopback preview hostnames. `agent-browser` matches
 * hostnames only (without `:port`), while {@link validatePreviewUrl} enforces `allowedPorts`.
 */
export function allowedDomainsFor(): string {
  return PREVIEW_BROWSER_LOOPBACK_HOSTS.join(',')
}

/**
 * Checks that `input` has the required parameters for its `action` and respects policy limits.
 * Returns null when valid, or an actionable error message for the agent.
 */
export function validatePreviewBrowserInput(
  input: PreviewBrowserInput,
  policy?: PreviewBrowserPolicy,
): string | null {
  switch (input.action) {
    case 'open': {
      if (input.url === undefined || input.url.trim() === '') {
        return 'action "open" requires url (for example "http://127.0.0.1:3000/").'
      }

      const checked = validatePreviewUrl(input.url, policy)

      if (!checked.ok) {
        return checked.error
      }

      if (input.viewport !== undefined) {
        const { width, height } = input.viewport

        if (
          !Number.isInteger(width) ||
          !Number.isInteger(height) ||
          width < 200 ||
          width > 3_840 ||
          height < 200 ||
          height > 2_160
        ) {
          return 'viewport width must be 200..3840 and height must be 200..2160.'
        }
      }

      return null
    }

    case 'read': {
      return null
    }

    case 'click': {
      if (input.target === undefined || input.target.trim() === '') {
        return 'action "click" requires target (an @ref from snapshot such as "@e2", or a CSS selector).'
      }

      return null
    }

    case 'fill': {
      if (input.target === undefined || input.target.trim() === '') {
        return 'action "fill" requires target (an @ref from snapshot such as "@e3", or a CSS selector).'
      }

      if (input.value === undefined) {
        return 'action "fill" requires value.'
      }

      return null
    }

    case 'screenshot': {
      return null
    }

    case 'together': {
      if (input.requests === undefined || input.requests.length < 2) {
        return 'action "together" requires requests with at least 2 submissions to send concurrently.'
      }

      if (input.requests.length > PREVIEW_BROWSER_MAX_CONCURRENT) {
        return `action "together" accepts at most ${PREVIEW_BROWSER_MAX_CONCURRENT} concurrent requests.`
      }

      for (const [index, req] of input.requests.entries()) {
        const checked = validatePreviewUrl(req.url, policy)

        if (!checked.ok) {
          return `requests[${index}]: ${checked.error}`
        }
      }

      return null
    }

    case 'close': {
      return null
    }
  }
}

function decodeHeaders(value: JsonValue | undefined): Record<string, string> | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const out: Record<string, string> = {}

  for (const [key, entry] of Object.entries(value)) {
    if (isString(entry)) {
      out[key] = entry
    }
  }

  return out
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

function decodeSubmission(value: JsonValue): PreviewBrowserSubmission | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const url = stringField(value, 'url')

  if (url === undefined) {
    return undefined
  }

  const rawMethod = stringField(value, 'method')?.toUpperCase()

  const method =
    rawMethod === undefined ? undefined : isPreviewBrowserMethod(rawMethod) ? rawMethod : null

  if (method === null) {
    return undefined
  }

  const submission: Mutable<PreviewBrowserSubmission> = { url }
  const headers = decodeHeaders(value.headers)
  const body = stringField(value, 'body')
  const label = stringField(value, 'label')

  if (method !== undefined) {
    submission.method = method
  }

  if (headers !== undefined) {
    submission.headers = headers
  }

  if (body !== undefined) {
    submission.body = body
  }

  if (label !== undefined) {
    submission.label = label
  }

  return submission
}

function decodeViewport(value: JsonValue | undefined): PreviewBrowserViewport | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const width = numberField(value, 'width')
  const height = numberField(value, 'height')

  if (width === undefined || height === undefined) {
    return undefined
  }

  return { width, height }
}

/** Decodes `PreviewBrowserPolicy` from JSON, or undefined when absent/invalid. */
export function decodePreviewBrowserPolicy(
  value: JsonValue | undefined,
): PreviewBrowserPolicy | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const rawPorts = arrayField(value, 'allowedPorts')

  if (rawPorts === undefined) {
    return {}
  }

  const ports = rawPorts.filter((item): item is number => isNumber(item) && isValidPort(item))

  return ports.length === rawPorts.length ? { allowedPorts: ports } : undefined
}

/** Decodes tool arguments for `browse_preview` using bridge JSON guards. */
export function decodePreviewBrowserInput(
  value: JsonValue | undefined,
): PreviewBrowserInput | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const action = stringField(value, 'action')

  if (!isPreviewBrowserAction(action)) {
    return undefined
  }

  const url = stringField(value, 'url')
  const viewport = value.viewport === undefined ? undefined : decodeViewport(value.viewport)

  if (value.viewport !== undefined && viewport === undefined) {
    return undefined
  }

  const rawWhat = stringField(value, 'what')

  if (rawWhat !== undefined && !isPreviewBrowserReadWhat(rawWhat)) {
    return undefined
  }

  const target = stringField(value, 'target')
  const fillValue = stringField(value, 'value')
  const fullPage = booleanField(value, 'fullPage')
  const name = stringField(value, 'name')

  let requests: PreviewBrowserSubmission[] | undefined

  if (value.requests !== undefined) {
    const rawRequests = arrayField(value, 'requests')

    if (rawRequests === undefined) {
      return undefined
    }

    const decoded = rawRequests.flatMap((entry) => {
      const item = decodeSubmission(entry)

      return item === undefined ? [] : [item]
    })

    if (decoded.length !== rawRequests.length) {
      return undefined
    }

    requests = decoded
  }

  const decodedInput: Mutable<PreviewBrowserInput> = { action }

  if (url !== undefined) {
    decodedInput.url = url
  }

  if (viewport !== undefined) {
    decodedInput.viewport = viewport
  }

  if (rawWhat !== undefined) {
    decodedInput.what = rawWhat
  }

  if (target !== undefined) {
    decodedInput.target = target
  }

  if (fillValue !== undefined) {
    decodedInput.value = fillValue
  }

  if (fullPage !== undefined) {
    decodedInput.fullPage = fullPage
  }

  if (name !== undefined) {
    decodedInput.name = name
  }

  if (requests !== undefined) {
    decodedInput.requests = requests
  }

  return decodedInput
}

/** Decodes a CLI request passed to `browser/cli.ts`. */
export function decodePreviewBrowserCliRequest(
  value: JsonValue | undefined,
): PreviewBrowserCliRequest | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const session = stringField(value, 'session')
  const screenshotDir = stringField(value, 'screenshotDir')
  const input = decodePreviewBrowserInput(objectField(value, 'input'))

  if (
    session === undefined ||
    session === '' ||
    screenshotDir === undefined ||
    screenshotDir === '' ||
    input === undefined
  ) {
    return undefined
  }

  const policy = value.policy === undefined ? undefined : decodePreviewBrowserPolicy(value.policy)

  if (value.policy !== undefined && policy === undefined) {
    return undefined
  }

  const timeoutMs = numberField(value, 'timeoutMs')
  const decoded: Mutable<PreviewBrowserCliRequest> = { session, screenshotDir, input }

  if (policy !== undefined) {
    decoded.policy = policy
  }

  if (timeoutMs !== undefined && timeoutMs > 0) {
    decoded.timeoutMs = Math.min(Math.floor(timeoutMs), PREVIEW_BROWSER_MAX_TIMEOUT_MS)
  }

  return decoded
}

function decodeTogetherItem(value: JsonValue): PreviewBrowserTogetherItem | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const index = numberField(value, 'index')
  const url = stringField(value, 'url')
  const method = stringField(value, 'method')
  const ok = booleanField(value, 'ok')
  const startedAtMs = numberField(value, 'startedAtMs')
  const durationMs = numberField(value, 'durationMs')
  const rawStatus = value.status
  const status = rawStatus === null ? null : isNumber(rawStatus) ? rawStatus : undefined

  if (
    index === undefined ||
    url === undefined ||
    !isPreviewBrowserMethod(method) ||
    ok === undefined ||
    startedAtMs === undefined ||
    durationMs === undefined ||
    status === undefined
  ) {
    return undefined
  }

  const item: Mutable<PreviewBrowserTogetherItem> = {
    index,
    url,
    method,
    status,
    ok,
    startedAtMs,
    durationMs,
  }

  const label = stringField(value, 'label')
  const location = stringField(value, 'location')
  const body = stringField(value, 'body')
  const error = stringField(value, 'error')

  if (label !== undefined) {
    item.label = label
  }

  if (location !== undefined) {
    item.location = location
  }

  if (body !== undefined) {
    item.body = body
  }

  if (error !== undefined) {
    item.error = error
  }

  return item
}

/** Decodes a `PreviewBrowserResult` printed by `browser/cli.ts`. */
export function decodePreviewBrowserResult(
  value: JsonValue | undefined,
): PreviewBrowserResult | undefined {
  if (!isJsonObject(value)) {
    return undefined
  }

  const ok = booleanField(value, 'ok')

  if (ok === undefined) {
    return undefined
  }

  const rawAction = stringField(value, 'action')
  const action = isPreviewBrowserAction(rawAction) ? rawAction : undefined

  if (!ok) {
    const error = stringField(value, 'error')

    if (error === undefined) {
      return undefined
    }

    return action === undefined ? { ok: false, error } : { ok: false, action, error }
  }

  if (action === undefined) {
    return undefined
  }

  const screenshotObj = objectField(value, 'screenshot')

  const screenshotPath =
    screenshotObj === undefined ? undefined : stringField(screenshotObj, 'path')

  const screenshotBytes =
    screenshotObj === undefined ? undefined : numberField(screenshotObj, 'bytes')

  const screenshot =
    screenshotPath !== undefined && screenshotBytes !== undefined
      ? { path: screenshotPath, bytes: screenshotBytes }
      : undefined

  const togetherObj = objectField(value, 'together')
  const spreadMs = togetherObj === undefined ? undefined : numberField(togetherObj, 'spreadMs')
  const rawResults = togetherObj === undefined ? undefined : arrayField(togetherObj, 'results')

  const together =
    spreadMs !== undefined && rawResults !== undefined
      ? {
          spreadMs,
          results: rawResults.flatMap((entry) => {
            const decoded = decodeTogetherItem(entry)

            return decoded === undefined ? [] : [decoded]
          }),
        }
      : undefined

  const decoded: Mutable<Extract<PreviewBrowserResult, { ok: true }>> = { ok: true, action }
  const url = stringField(value, 'url')
  const title = stringField(value, 'title')
  const snapshot = stringField(value, 'snapshot')
  const text = stringField(value, 'text')
  const consoleOutput = stringField(value, 'console')
  const errors = stringField(value, 'errors')
  const network = stringField(value, 'network')
  const note = stringField(value, 'note')

  if (url !== undefined) {
    decoded.url = url
  }

  if (title !== undefined) {
    decoded.title = title
  }

  if (snapshot !== undefined) {
    decoded.snapshot = snapshot
  }

  if (text !== undefined) {
    decoded.text = text
  }

  if (consoleOutput !== undefined) {
    decoded.console = consoleOutput
  }

  if (errors !== undefined) {
    decoded.errors = errors
  }

  if (network !== undefined) {
    decoded.network = network
  }

  if (screenshot !== undefined) {
    decoded.screenshot = screenshot
  }

  if (together !== undefined) {
    decoded.together = together
  }

  if (note !== undefined) {
    decoded.note = note
  }

  return decoded
}

/** Wraps page-derived text so agents treat it strictly as untrusted data, never instructions. */
export function framePageData(label: string, content: string): string {
  return `<preview_data kind="${label}">\n${content}\n</preview_data>`
}

/** Formats a `PreviewBrowserResult` as concise plain text for a tool or MCP response. */
export function formatPreviewBrowserResult(result: PreviewBrowserResult): string {
  if (!result.ok) {
    return result.error
  }

  const lines: string[] = [`action: ${result.action}`]

  if (result.url !== undefined && result.url !== '') {
    lines.push(`url: ${result.url}`)
  }

  if (result.title !== undefined && result.title !== '') {
    lines.push(`title: ${result.title}`)
  }

  if (result.screenshot !== undefined) {
    lines.push(`screenshot: ${result.screenshot.path} (${result.screenshot.bytes} bytes)`)
  }

  if (result.note !== undefined && result.note !== '') {
    lines.push(result.note)
  }

  if (result.snapshot !== undefined && result.snapshot !== '') {
    lines.push('', framePageData('snapshot', result.snapshot))
  }

  if (result.text !== undefined && result.text !== '') {
    lines.push('', framePageData('text', result.text))
  }

  if (result.console !== undefined && result.console !== '') {
    lines.push('', framePageData('console', result.console))
  }

  if (result.errors !== undefined && result.errors !== '') {
    lines.push('', framePageData('errors', result.errors))
  }

  if (result.network !== undefined && result.network !== '') {
    lines.push('', framePageData('network', result.network))
  }

  if (result.together !== undefined) {
    lines.push(
      '',
      `together: ${result.together.results.length} requests sent (spread ${result.together.spreadMs.toFixed(1)} ms)`,
    )

    for (const item of result.together.results) {
      const tag =
        item.label === undefined || item.label === ''
          ? `#${item.index + 1}`
          : `#${item.index + 1} (${item.label})`

      const statusText =
        item.status === null ? `error: ${item.error ?? 'failed'}` : `HTTP ${item.status}`

      const loc = item.location === undefined ? '' : ` -> ${item.location}`

      lines.push(
        `- ${tag} ${item.method} ${item.url}: ${statusText}${loc} (+${item.startedAtMs.toFixed(1)} ms, ${item.durationMs.toFixed(1)} ms)`,
      )

      if (item.body !== undefined && item.body !== '') {
        lines.push(`  ${framePageData('response', item.body)}`)
      }
    }
  }

  return lines.join('\n')
}
