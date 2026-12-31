import {
  ArchilClient,
  type ArchilCreateRequest,
  type ArchilEgressPolicy,
  type ArchilImage,
  type ArchilMount,
  type ArchilSandbox,
} from './archil-client'
import type { SandboxProcesses } from './archil-process'
import type { SandboxEnv } from './env'
import { shellQuote } from './exec-argv'
import { terminalInput } from './terminal-input'
import { nonEmpty } from './text'
import { resolvePath } from './workspace'

/**
 * Archil sandboxes: Firecracker microVMs whose root disk survives a stop and a start.
 *
 * A person's own sandbox (`user:<orgId>:<userId>`) is kept for them in each organization. It keeps
 * its disk when it stops, so whatever they signed in to there is still signed in when it starts
 * again. Shuttle never reads that sign-in: it only checks that the file is there (`test -s`). The
 * sandbox is stopped when idle, by Shuttle's own timer, and never paused on purpose (a pause
 * would keep a copy of its memory). It is never forked, never snapshotted, and its disk
 * checkpoint is never asked for. Its egress allows everything with no rule that would decrypt,
 * rewrite or forward traffic, so the vendors' own sign-in and API hosts are reached untouched.
 * It is deleted when its person disconnects their last agent.
 *
 * Archil never changes a sandbox's image, so a person's sandbox is replaced when the deployment's
 * image changes: see `archil-personal.ts`.
 *
 * Any other sandbox on Archil is one a host runs on its own key, and the host chooses its
 * machine (`ArchilSandboxPolicy`).
 */

/** The home directory of the image's user. Shuttle's image runs as root. */
export const SANDBOX_HOME = '/root'

/**
 * Where the vendors' command lines keep their sign-ins and settings, pinned to the root disk. A
 * person's sandbox gets these in its environment, so no process can move them onto a mount.
 */
export const PINNED_CONFIG_ENV = {
  CLAUDE_CONFIG_DIR: `${SANDBOX_HOME}/.claude`,
  CODEX_HOME: `${SANDBOX_HOME}/.codex`,
} satisfies Record<string, string>

/**
 * Shell that makes each directory `PINNED_CONFIG_ENV` names, readable only by the owner, when it
 * is missing. Pinning a directory does not make it, and a vendor whose directory is missing will
 * not start (Codex: "CODEX_HOME points to ..., but that path does not exist").
 */
export function pinnedConfigDirsCommand(
  dirs: readonly string[] = Object.values(PINNED_CONFIG_ENV),
): string {
  return `for dir in ${dirs.map(shellQuote).join(' ')}; do [ -d "$dir" ] || { mkdir -p -- "$dir" && chmod 700 "$dir"; }; done`
}

/** Paths in the home directory that hold the vendors' sign-ins and settings. */
export const SIGN_IN_PATHS: readonly string[] = [
  '.claude',
  '.claude.json',
  '.codex',
  '.config',
  '.cursor',
  '.gemini',
  '.antigravity',
].map((path) => `${SANDBOX_HOME}/${path}`)

/** Directories no disk may be mounted over, or inside: the homes and every sign-in path. */
const PROTECTED_MOUNT_PATHS = [SANDBOX_HOME, '/home', ...SIGN_IN_PATHS]

/** CPU and memory for a person's sandbox when the host does not say. */
const PERSONAL_VCPUS = 2
const PERSONAL_MEMORY_MIB = 4096

/** The longest one powered-on session may last on Archil; it pauses after that. */
const SESSION_LIMIT_SECONDS = 86_400

/** What the host decides for a sandbox that is not a person's, each time it is started. */
export interface ArchilSandboxSpec {
  /**
   * The machine's name at Archil, when the host names its machines itself: lower case letters,
   * digits and hyphens, at most 63 characters, starting with a letter or digit. Left out, the name
   * is made from the Shuttle sandbox's (`archilSandboxName`). It must stay the same for the
   * sandbox's whole life, since the sandbox is found again by it.
   */
  readonly name?: string
  readonly image: ArchilImage
  /** Applies when the sandbox is created. Archil keeps a sandbox's size for its whole life. */
  readonly vcpuCount: number
  readonly memoryMib: number
  /** Required: there is no default policy. */
  readonly egress: ArchilEgressPolicy
  /** The host's labels. Where one has the same key as a label Shuttle adds, the host's is kept. */
  readonly labels: Readonly<Record<string, string>>
  readonly maxTtlSeconds: number
  readonly idleTtlSeconds: number
  readonly onTimeout: 'pause' | 'delete'
  readonly env?: Readonly<Record<string, string>>
  readonly mounts?: readonly ArchilMount[]
  /**
   * How long the sandbox may go without a command, a terminal or a preview before Shuttle's own
   * timer stops it, keeping its disk. Left out, `ARCHIL_IDLE_MS` (30 minutes).
   */
  readonly idleStopSeconds?: number
}

/** The host's choice of machine for Archil sandboxes that are not a person's own. */
export interface ArchilSandboxPolicy {
  /** The machine for this Shuttle sandbox, or null to refuse it. */
  sandboxFor(shuttleName: string): ArchilSandboxSpec | null
}

type ArchilEnv = Pick<
  SandboxEnv,
  | 'ARCHIL_API_KEY'
  | 'ARCHIL_REGION'
  | 'ARCHIL_API_URL'
  | 'ARCHIL_IMAGE'
  | 'ARCHIL_VCPUS'
  | 'ARCHIL_MEMORY_MIB'
  | 'ARCHIL_SANDBOXES'
>

export function archilConfigured(env: ArchilEnv): boolean {
  return (env.ARCHIL_API_KEY?.trim() ?? '') !== ''
}

/** The control-plane client for the deployment's key and region. */
export function archilClientFor(env: ArchilEnv): ArchilClient {
  const apiKey = env.ARCHIL_API_KEY?.trim() ?? ''

  if (apiKey === '') {
    throw new Error('ARCHIL_API_KEY is not set; Archil sandboxes are unavailable')
  }

  const baseUrl = nonEmpty(env.ARCHIL_API_URL?.trim())
  const region = nonEmpty(env.ARCHIL_REGION?.trim())

  if (baseUrl === undefined && region === undefined) {
    throw new Error('ARCHIL_REGION is not set; say which Archil region sandboxes run in')
  }

  return new ArchilClient({ apiKey, region, baseUrl })
}

const DIGEST_REFERENCE = /^[^\s@]+@sha256:[0-9a-f]{64}$/
const BUILT_IMAGE_ID = /^[0-9a-f]{64}$/

/** The image named by `value`, which must be pinned by digest. */
export function archilImage(value: string | undefined): ArchilImage {
  const image = value?.trim() ?? ''

  if (DIGEST_REFERENCE.test(image)) {
    return { kind: 'reference', reference: image }
  }

  if (BUILT_IMAGE_ID.test(image)) {
    return { kind: 'built', imageId: image }
  }

  throw new Error(
    image === ''
      ? 'ARCHIL_IMAGE is not set; give the sandbox image by digest (name@sha256:…) or an Archil image id'
      : `ARCHIL_IMAGE must name an image by digest (name@sha256:…) or be an Archil image id, not ${image}`,
  )
}

/** The 64 hex digits that say which image this is. */
function imageDigest(image: ArchilImage): string {
  return image.kind === 'built'
    ? image.imageId
    : image.reference.slice(image.reference.lastIndexOf(':') + 1)
}

/**
 * The label value that records which image a sandbox was made from. Two images have the same one
 * only when they are the same: it keeps 160 bits of the digest, which fits a label.
 */
export function imageLabel(image: ArchilImage): string {
  return `${image.kind}-${imageDigest(image).slice(0, 40)}`
}

/**
 * The egress policy of a person's sandbox: everything allowed, and no rule at all. Archil decrypts
 * traffic only for hosts with a transform, a forward or a drain rule (its firewall guide), and
 * its API spec says port 443 is terminated only "when domain rules are present". With no rules,
 * neither reading lets it see a vendor's sign-in.
 */
export function personalEgress(): ArchilEgressPolicy {
  return { default: 'allow' }
}

function covers(outer: string, inner: string): boolean {
  return outer === '/' || inner === outer || inner.startsWith(`${outer}/`)
}

/** Refuses a mount at, over or inside a home directory or a vendor's sign-in directory. */
export function checkMounts(mounts: readonly ArchilMount[]): void {
  for (const mount of mounts) {
    const trimmed = mount.path.replace(/\/+$/, '')
    const path = trimmed === '' ? '/' : trimmed

    const protectedPath = PROTECTED_MOUNT_PATHS.find(
      (guarded) => covers(path, guarded) || covers(guarded, path),
    )

    if (protectedPath !== undefined) {
      throw new Error(
        `A disk cannot be mounted at ${mount.path}: it would cover ${protectedPath}, where sign-ins live`,
      )
    }
  }
}

/** Whether `path` is a vendor's sign-in or settings path, or inside one. */
export function isSignInPath(path: string): boolean {
  const resolved = resolvePath(path)

  return SIGN_IN_PATHS.some((guarded) => covers(guarded, resolved))
}

/** A 64-bit FNV-1a hash in hex, to keep long names unique once shortened. */
function shortHash(text: string): string {
  let hash = 0xcbf29ce484222325n

  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte)
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }

  return hash.toString(16).padStart(16, '0')
}

/** Archil's longest sandbox name. */
const NAME_LIMIT = 63

/** `plain` cut to `limit` characters, ending with a hash of `full` when it was longer. */
function shortened(plain: string, full: string, limit: number): string {
  if (plain.length <= limit) {
    return plain
  }

  const hash = shortHash(full)

  return `${plain.slice(0, limit - hash.length - 1).replace(/-+$/, '')}-${hash}`
}

/** A name a host may give its machine. */
const HOST_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/

/** The machine name a host chose, checked, or the one made from the Shuttle sandbox's name. */
export function hostMachineName(
  spec: Pick<ArchilSandboxSpec, 'name'>,
  shuttleName: string,
): string {
  if (spec.name === undefined) {
    return archilSandboxName(shuttleName)
  }

  if (!HOST_NAME.test(spec.name)) {
    throw new Error(
      `An Archil sandbox name is lower case letters, digits and hyphens, at most 63 characters, not ${spec.name}`,
    )
  }

  return spec.name
}

/**
 * The deterministic Archil name for a Shuttle sandbox: lower case letters, digits and hyphens,
 * at most 63 characters, shortened with a hash of the full name when it is longer.
 */
export function archilSandboxName(shuttleName: string): string {
  return shortened(plainSandboxName(shuttleName), shuttleName, NAME_LIMIT)
}

/** How much of an image's digest tells one of a person's sandboxes from the next by name. */
const NAME_IMAGE_LENGTH = 12

/**
 * The name of the sandbox that takes the place of a person's earlier one. Archil's names are unique
 * and never change, and both exist while the files are carried over, so this one names its image.
 */
export function archilReplacementName(shuttleName: string, image: ArchilImage): string {
  const suffix = imageDigest(image).slice(0, NAME_IMAGE_LENGTH)
  const limit = NAME_LIMIT - suffix.length - 1

  return `${shortened(plainSandboxName(shuttleName), shuttleName, limit)}-${suffix}`
}

function plainSandboxName(shuttleName: string): string {
  return `shuttle-${shuttleName.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')}`.replaceAll(
    /^-+|-+$/g,
    '',
  )
}

function sizeSetting(value: string | undefined, fallback: number, name: string): number {
  const text = value?.trim() ?? ''

  if (text === '') {
    return fallback
  }

  const parsed = Number(text)

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a whole number, not ${text}`)
  }

  return parsed
}

/**
 * A label value Archil takes: 1 to 63 letters, digits, `.`, `_` or `-`. Anything else becomes
 * `-`, and a longer value keeps its start and ends with a hash of the whole.
 */
export function archilLabelValue(text: string): string {
  const plain = text.replaceAll(/[^A-Za-z0-9._-]/g, '-')

  if (plain.length === 0) {
    return '-'
  }

  if (plain.length <= NAME_LIMIT) {
    return plain
  }

  const hash = shortHash(text)

  return `${plain.slice(0, NAME_LIMIT - hash.length - 1)}-${hash}`
}

/** Which image a person's sandbox was made from (`imageLabel`). */
export const IMAGE_LABEL = 'shuttle.image'

/** Labels every Shuttle sandbox carries, so they can be found and told apart. */
export function shuttleLabels(shuttleName: string, kind: 'personal' | 'hosted') {
  return { app: 'shuttle', kind, 'shuttle.sandbox': archilLabelValue(shuttleName) }
}

/** The machine for a person's own sandbox. */
export function personalSandboxRequest(env: ArchilEnv, shuttleName: string): ArchilCreateRequest {
  const image = archilImage(env.ARCHIL_IMAGE)

  return {
    name: archilSandboxName(shuttleName),
    image,
    vcpuCount: sizeSetting(env.ARCHIL_VCPUS, PERSONAL_VCPUS, 'ARCHIL_VCPUS'),
    memoryMib: sizeSetting(env.ARCHIL_MEMORY_MIB, PERSONAL_MEMORY_MIB, 'ARCHIL_MEMORY_MIB'),
    env: { ...PINNED_CONFIG_ENV },
    egress: personalEgress(),
    mounts: [],
    labels: { ...shuttleLabels(shuttleName, 'personal'), [IMAGE_LABEL]: imageLabel(image) },
    maxTtlSeconds: SESSION_LIMIT_SECONDS,
    // Archil's idle timeout pauses. Shuttle stops an idle sandbox itself instead.
    idleTtlSeconds: 0,
    // Only reached by a sandbox kept busy for a whole day, which Archil then pauses.
    onTimeout: 'pause',
  }
}

/** The machine a host asked for, for a sandbox that is not a person's. */
export function hostSandboxRequest(
  spec: ArchilSandboxSpec,
  shuttleName: string,
): ArchilCreateRequest {
  const mounts = spec.mounts ?? []

  checkMounts(mounts)

  return {
    name: hostMachineName(spec, shuttleName),
    image: spec.image,
    vcpuCount: spec.vcpuCount,
    memoryMib: spec.memoryMib,
    env: { ...spec.env },
    egress: spec.egress,
    mounts,
    labels: { ...shuttleLabels(shuttleName, 'hosted'), ...spec.labels },
    maxTtlSeconds: spec.maxTtlSeconds,
    idleTtlSeconds: spec.idleTtlSeconds,
    onTimeout: spec.onTimeout,
  }
}

/** What `ensureArchilSandbox` needs of the client, so tests can count the calls. */
export type SandboxLifecycle = Pick<
  ArchilClient,
  'findSandbox' | 'getSandbox' | 'createSandbox' | 'startSandbox'
>

/** States a sandbox leaves on its own, which are waited out. */
const PASSING_STATES = new Set(['pending', 'stopping', 'pausing', 'deleting'])

/** Longest wait for a sandbox to come up from whatever state it is in. */
const ENSURE_TIMEOUT_MS = 240_000

/**
 * The running sandbox `request` describes: found by its name, created the first time, started
 * from its disk when it had stopped. A paused sandbox is started cold, which discards its memory.
 */
export async function ensureArchilSandbox(
  client: SandboxLifecycle,
  request: ArchilCreateRequest,
  pauseMs = 1000,
): Promise<ArchilSandbox> {
  const sandbox = await client.findSandbox(request.name)

  return (
    (sandbox === null ? null : await startArchilSandbox(client, sandbox, pauseMs)) ??
    client.createSandbox(request)
  )
}

/** `found`, running: started from its disk when it had stopped. Null when it has been deleted. */
export async function startArchilSandbox(
  client: Pick<SandboxLifecycle, 'getSandbox' | 'startSandbox'>,
  found: ArchilSandbox,
  pauseMs = 1000,
): Promise<ArchilSandbox | null> {
  const deadline = Date.now() + ENSURE_TIMEOUT_MS
  let sandbox: ArchilSandbox | null = found

  for (;;) {
    if (sandbox === null || sandbox.status === 'deleted') {
      return null
    }

    if (sandbox.status === 'running') {
      return sandbox
    }

    if (Date.now() >= deadline) {
      throw new Error(`Archil sandbox ${sandbox.name} did not start; it is ${sandbox.status}`)
    }

    if (!PASSING_STATES.has(sandbox.status)) {
      try {
        return await client.startSandbox(sandbox.id)
      } catch {
        // Someone else changed its state between the look and the start. Look again.
      }
    }

    await new Promise((resolve) => setTimeout(resolve, pauseMs))
    sandbox = await client.getSandbox(sandbox.id)
  }
}

/** What deleting needs of the client. */
export type SandboxRemoval = Pick<ArchilClient, 'getSandbox' | 'stopSandbox' | 'deleteSandbox'>

/**
 * Stops and deletes the sandbox called `name`, then reads it back to be sure it is gone. Archil
 * deletes only a stopped sandbox, and its disk goes with it.
 */
export async function deleteArchilSandbox(
  client: SandboxRemoval & Pick<ArchilClient, 'findSandbox'>,
  name: string,
): Promise<void> {
  const sandbox = await client.findSandbox(name)

  if (sandbox !== null && sandbox.status !== 'deleted') {
    await removeArchilSandbox(client, sandbox)
  }
}

/** Stops and deletes this sandbox, then reads it back to be sure it is gone. */
export async function removeArchilSandbox(
  client: SandboxRemoval,
  sandbox: ArchilSandbox,
): Promise<void> {
  if (sandbox.status !== 'stopped' && sandbox.status !== 'exited' && sandbox.status !== 'failed') {
    await client.stopSandbox(sandbox.id)
  }

  await client.deleteSandbox(sandbox.id)

  const after = await client.getSandbox(sandbox.id)

  if (after !== null && after.status !== 'deleted' && after.status !== 'deleting') {
    throw new Error(`Archil sandbox ${sandbox.name} is still ${after.status} after it was deleted`)
  }
}

/** Where a terminal opens when the directory asked for is not in this sandbox. */
const TERMINAL_HOME = '/workspace'

/**
 * Upgrades a request into a shell in the sandbox: a process with a terminal, its output sent to
 * the browser as it comes and the browser's keys sent to its stdin.
 */
export async function openArchilTerminal(
  request: Request,
  processes: SandboxProcesses,
  directoryExists: (path: string) => Promise<boolean>,
  onClose: () => void = () => {},
): Promise<Response> {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return Response.json({ error: 'Expected WebSocket upgrade' }, { status: 426 })
  }

  const url = new URL(request.url)

  const size = (name: string, fallback: number) => {
    const value = Number(url.searchParams.get(name) ?? fallback)

    return Number.isFinite(value) && value > 0 ? value : fallback
  }

  const asked = nonEmpty(url.searchParams.get('cwd')) ?? TERMINAL_HOME
  const cwd = (await directoryExists(asked)) ? asked : TERMINAL_HOME
  const pair = new WebSocketPair()
  const client = pair[0]
  const server = pair[1]

  server.accept()

  const closeSocket = (reason: string) => {
    try {
      server.close(1000, reason)
    } catch {
      // Already closed.
    }
  }

  const shell = await processes.run('exec bash -l', {
    cwd,
    // Without these the shell assumes a terminal with no colour and no cursor movement.
    env: { TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'C.UTF-8' },
    terminal: { cols: size('cols', 80), rows: size('rows', 24) },
    onOutput: (chunk) => {
      try {
        server.send(chunk.data)
      } catch {
        // The browser went away; the close handler ends the shell.
      }
    },
  })

  void shell.wait().then(
    () => closeSocket('process exited'),
    () => closeSocket('terminal failed'),
  )

  const encoder = new TextEncoder()

  server.addEventListener('message', (event) => {
    const input = terminalInput(event)

    if (input === null) {
      return
    }

    switch (input.kind) {
      case 'resize':
        void processes.resize(shell.id, input.cols, input.rows).catch(() => {})
        return
      case 'text':
        void shell.write(encoder.encode(input.text)).catch(() => {})
        return
      case 'bytes':
        void shell.write(input.bytes).catch(() => {})
        return
    }
  })

  server.addEventListener('close', () => {
    void processes.kill(shell.id).catch(() => {})
    onClose()
  })

  return new Response(null, { status: 101, webSocket: client })
}

/** Private access to one port: the hostname Archil gave it and the token that opens it. */
export interface PortAccess {
  readonly hostname: string
  readonly token: string
}

/**
 * Forwards a preview request to a port in the sandbox through a port token. The port is never
 * public: the token goes in `X-Archil-Token` from here, and never reaches the browser.
 */
export async function proxyArchilPreview(
  request: Request,
  access: PortAccess,
  /** The body to send, when it is not the request's own (which can be read only once). */
  body: ReadableStream | null = request.body,
  send: (request: Request) => Promise<Response> = (outgoing) => fetch(outgoing),
): Promise<Response> {
  const incoming = new URL(request.url)
  const target = new URL(`https://${access.hostname}`)

  target.pathname = incoming.pathname
  target.search = incoming.search

  const headers = new Headers(request.headers)

  headers.delete('host')
  headers.set('X-Archil-Token', access.token)

  return send(new Request(target, { method: request.method, headers, body }))
}
