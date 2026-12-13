import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ClientFrameSchema,
  Exit_Status,
  Limits,
  ServerFrameSchema,
} from '@archildata/api-types/process'
import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf'
import { z } from 'zod'

import { ArchilClient } from '../archil-client'
import {
  PROCESS_PROTOCOL,
  TOKEN_SUBPROTOCOL_PREFIX,
  type OpenProcessSocket,
  type ProcessSocket,
} from '../archil-process'

/**
 * Archil in memory, for tests: the control plane's sandbox calls and the `archil.connect.v2`
 * process protocol, built from Archil's API spec (`archil-openapi.yaml`, `@archildata/api-types`)
 * and its SDK's protocol scenarios (`spec/scenarios/process/`).
 *
 * It keeps Archil's rules: names are unique and shaped as Archil accepts them; only a stopped,
 * exited or failed sandbox can be deleted; a process connection needs a running sandbox and a
 * token it issued; output is sent within the reader's flow-control window and carries offsets,
 * so an attach can resume from any of them; a stop leaves a disk checkpoint behind, as Archil's
 * does. Calls that Shuttle must never make (fork, pause, resume, exposing a port, reading the
 * network policy) work here too, and are recorded, so a test can show they were never made.
 *
 * Commands run for real, through `sh -c`, in a directory of their own per sandbox that stands in
 * for its root disk and survives a stop. `HOME` points at a folder inside it.
 */

const MAX_DATA: number = Limits.MAX_DATA_BYTES
const INITIAL_WINDOW: number = Limits.INITIAL_WINDOW
const MIN_DATA_COST: number = Limits.MIN_DATA_COST

const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/
const RESERVED_MOUNTS = ['/usr', '/etc', '/var', '/opt', '/dev', '/proc', '/sys', '/bin', '/lib']

type State =
  | 'pending'
  | 'running'
  | 'pausing'
  | 'paused'
  | 'stopping'
  | 'stopped'
  | 'exited'
  | 'failed'
  | 'deleting'
  | 'deleted'

export interface FakeSandbox {
  readonly id: string
  readonly name: string
  status: State
  readonly labels: Record<string, string>
  readonly body: CreateBody
  /** The folder standing in for the root disk. */
  readonly disk: string
  checkpoint: string | null
  /** Whether it holds a memory snapshot, which only a pause takes. */
  memorySnapshot: boolean
  starts: number
}

const egressSchema = z.object({
  default: z.enum(['allow', 'deny']),
  allow: z
    .array(
      z.union([
        z.string(),
        z.object({
          target: z.string(),
          transform: z.object({ headers: z.record(z.string(), z.string()).optional() }).optional(),
          forward_url: z.string().optional(),
        }),
      ]),
    )
    .optional(),
  deny: z.array(z.string()).optional(),
  drain_on_pause: z.array(z.string()).optional(),
})

const createBody = z.object({
  name: z.string(),
  base_image: z.string().optional(),
  image_id: z.string().optional(),
  vcpu_count: z.number().int().min(1).max(32),
  mem_size_mib: z.number().int().min(256).max(65_536),
  env: z.record(z.string(), z.string()).optional(),
  network: z.object({ egress: egressSchema.optional() }).optional(),
  mounts: z
    .array(
      z.object({
        disk_id: z.string(),
        path: z.string().optional(),
        subdirectory: z.string().optional(),
        read_only: z.boolean().optional(),
        conditional: z.boolean().optional(),
        queue_ms: z.number().optional(),
      }),
    )
    .optional(),
  labels: z.record(z.string(), z.string()).optional(),
  max_ttl_seconds: z.number().int().min(60).max(86_400).optional(),
  idle_ttl_seconds: z.number().int().min(0).max(86_400).optional(),
  on_timeout: z.enum(['pause', 'delete']).optional(),
  enable_service_ingress: z.boolean().optional(),
  ports: z.array(z.number()).optional(),
})

export type CreateBody = z.infer<typeof createBody>

const portTokenBody = z.object({ port: z.number().int(), ttl: z.string().optional() })

/** One call the fake received. */
export interface FakeCall {
  readonly method: string
  readonly path: string
  readonly body: string | null
}

/** What a command in the fake sees and how it answers. */
export interface FakeCommand {
  readonly sandbox: FakeSandbox
  readonly command: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
}

interface FakeProcess {
  readonly id: string
  readonly sandboxId: string
  readonly log: { stream: 'stdout' | 'stderr'; offset: number; data: Uint8Array }[]
  cursor: number
  exit: { status: Exit_Status; exitCode?: number } | null
  readonly followers: Set<Follower>
  readonly stdin: Uint8Array[]
  stdinClosed: boolean
  wake: () => void
  kill: () => void
  terminal: { cols: number; rows: number } | null
}

interface Follower {
  readonly socket: FakeSocket
  readonly channelId: number
  credit: number
  sentTo: number
  detached: boolean
}

type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json | undefined }

function json(status: number, body: { readonly [key: string]: Json | undefined } | null): Response {
  return body === null ? new Response(null, { status }) : Response.json(body, { status })
}

function failure(status: number, code: string, error: string): Response {
  return json(status, { success: false, error, code })
}

function covers(outer: string, inner: string): boolean {
  return inner === outer || inner.startsWith(`${outer}/`)
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const joined = new Uint8Array(total)
  let at = 0

  for (const part of parts) {
    joined.set(part, at)
    at += part.byteLength
  }

  return joined
}

type ServerBody = NonNullable<MessageInitShape<typeof ServerFrameSchema>['body']>

/** One end of an in-memory WebSocket: the fake's side. The client holds the other. */
class FakeSocket implements ProcessSocket {
  readonly protocol = PROCESS_PROTOCOL
  private readonly messages: ((data: Uint8Array) => void)[] = []
  private readonly closes: (() => void)[] = []
  closed = false

  constructor(
    readonly sandboxId: string,
    private readonly receive: (socket: FakeSocket, data: Uint8Array) => void,
  ) {}

  /** Client to fake. */
  send(data: Uint8Array): void {
    if (this.closed) {
      throw new Error('socket closed')
    }

    const copy = data.slice()

    queueMicrotask(() => this.receive(this, copy))
  }

  close(): void {
    if (this.closed) {
      return
    }

    this.closed = true

    queueMicrotask(() => {
      for (const listener of this.closes) {
        listener()
      }
    })
  }

  onMessage(listener: (data: Uint8Array) => void): void {
    this.messages.push(listener)
  }

  onClose(listener: () => void): void {
    this.closes.push(listener)
  }

  /** Fake to client. */
  frame(channelId: number, body: ServerBody): void {
    if (this.closed) {
      return
    }

    const bytes = toBinary(ServerFrameSchema, create(ServerFrameSchema, { channelId, body }))

    queueMicrotask(() => {
      for (const listener of this.messages) {
        listener(bytes)
      }
    })
  }
}

export class FakeArchil {
  readonly apiKey = 'archil-test-key'
  readonly sandboxes = new Map<string, FakeSandbox>()
  readonly calls: FakeCall[] = []
  /** Every command a sandbox was asked to run, in order. */
  readonly commands: { readonly sandboxId: string; readonly command: string }[] = []
  readonly processes = new Map<string, FakeProcess>()
  /** Requests that reached a port through a token, by port. */
  readonly portRequests: { port: number; url: string }[] = []
  private readonly tokens = new Map<string, string>()
  private readonly portTokens = new Map<string, { sandboxId: string; port: number }>()
  private readonly sockets = new Set<FakeSocket>()
  private next = 1

  constructor(
    /** Answers a request that reached a port in a sandbox. */
    private readonly servePort: (port: number, request: Request) => Promise<Response> = async () =>
      new Response('hello from the port'),
  ) {}

  /** A client wired to this fake. */
  client(): ArchilClient {
    return new ArchilClient({
      apiKey: this.apiKey,
      baseUrl: 'https://control.fake.archil.test',
      fetch: (request) => this.fetch(request),
      openSocket: this.openSocket,
      pollMs: 1,
    })
  }

  /** The calls made to a path ending with `suffix`, of any sandbox. */
  callsTo(suffix: string): FakeCall[] {
    return this.calls.filter((call) => call.path.split('?')[0]?.endsWith(suffix) === true)
  }

  readonly fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)

    if (url.hostname.endsWith('.fake.archil.app')) {
      return this.port(url, request)
    }

    const body = request.method === 'GET' ? null : await request.text()

    this.calls.push({ method: request.method, path: url.pathname + url.search, body })

    if (request.headers.get('authorization') !== `Bearer ${this.apiKey}`) {
      return new Response('Unauthorized', { status: 401 })
    }

    return this.route(request.method, url, body === null || body === '' ? null : body)
  }

  private async port(url: URL, request: Request): Promise<Response> {
    const token = request.headers.get('x-archil-token') ?? ''
    const grant = this.portTokens.get(token)
    const [portText = '', sandboxId = ''] = url.hostname.split('.')[0]?.split(/-(.*)/s) ?? []

    if (grant === undefined || grant.sandboxId !== sandboxId || String(grant.port) !== portText) {
      return new Response('Unauthorized', { status: 401 })
    }

    const sandbox = this.sandboxes.get(sandboxId)

    // A request with a valid token starts a stopped sandbox, as Archil documents.
    if (sandbox !== undefined && sandbox.status !== 'running') {
      this.boot(sandbox)
    }

    this.portRequests.push({ port: grant.port, url: url.toString() })

    return this.servePort(grant.port, request)
  }

  private route(method: string, url: URL, body: string | null): Response {
    const parts = url.pathname.split('/').filter((part) => part !== '')

    if (parts[0] !== 'api' || parts[1] !== 'sandboxes') {
      return failure(404, 'not_found', 'Not found')
    }

    const id = parts[2]
    const action = parts[3]

    if (id === undefined) {
      return method === 'POST' ? this.create(body, url) : this.list(url)
    }

    const sandbox = this.sandboxes.get(id)

    if (sandbox === undefined || sandbox.status === 'deleted') {
      return failure(404, 'not_found', 'Sandbox not found')
    }

    switch (`${method} ${action ?? ''}`) {
      case 'GET ':
        this.advance(sandbox)

        return json(200, { success: true, data: this.wire(sandbox) })
      case 'DELETE ':
        return this.remove(sandbox)
      case 'POST start':
        return this.start(sandbox)
      case 'POST stop':
        return this.stop(sandbox)
      case 'POST pause':
        sandbox.status = 'paused'
        sandbox.memorySnapshot = true
        sandbox.checkpoint = `chk-${this.next++}`
        this.closeSockets(sandbox.id)

        return json(202, { success: true, data: this.wire(sandbox) })
      case 'POST resume':
        sandbox.status = 'running'

        return json(200, { success: true, data: this.wire(sandbox) })
      case 'POST fork':
        return json(202, { success: true, data: this.wire(sandbox) })
      case 'POST connections':
        return this.connection(sandbox)
      case 'POST port-tokens':
        return this.portToken(sandbox, body)
      case 'PUT ports':
      case 'GET network':
      case 'PUT network':
      case 'POST timeout':
        return json(200, { success: true, data: {} })
      default:
        return failure(404, 'not_found', 'Not found')
    }
  }

  private wire(sandbox: FakeSandbox) {
    const wire = {
      sandbox_id: sandbox.id,
      name: sandbox.name,
      labels: sandbox.labels,
      status: sandbox.status,
      vcpu_count: sandbox.body.vcpu_count,
      mem_size_mib: sandbox.body.mem_size_mib,
      max_ttl_seconds: sandbox.body.max_ttl_seconds ?? 86_400,
      idle_ttl_seconds: sandbox.body.idle_ttl_seconds ?? 1800,
      on_timeout: sandbox.body.on_timeout ?? 'pause',
      max_concurrent_execs: 32,
      base_image: sandbox.body.base_image ?? '',
      created_at: '2026-12-06T12:00:00Z',
      last_active_at: '2026-12-06T12:00:00Z',
    }

    // Archil reports the checkpoint a stop or pause leaves behind.
    return sandbox.checkpoint === null ? wire : { ...wire, checkpoint: sandbox.checkpoint }
  }

  private list(url: URL): Response {
    const name = url.searchParams.get('name')
    const labels = url.searchParams.getAll('label').map((label) => label.split('='))

    const sandboxes = [...this.sandboxes.values()].filter(
      (sandbox) =>
        sandbox.status !== 'deleted' &&
        (name === null || sandbox.name === name) &&
        labels.every(([key = '', value = '']) => sandbox.labels[key] === value),
    )

    return json(200, { success: true, data: { sandboxes: sandboxes.map((s) => this.wire(s)) } })
  }

  private create(text: string | null, url: URL): Response {
    let parsed: CreateBody

    try {
      parsed = createBody.parse(JSON.parse(text ?? '{}'))
    } catch {
      return failure(400, 'bad_request', 'Invalid request body')
    }

    if (!NAME.test(parsed.name) || parsed.name.length > 63) {
      return failure(400, 'bad_request', 'Invalid sandbox name')
    }

    if (parsed.base_image !== undefined && parsed.image_id !== undefined) {
      return failure(400, 'bad_request', 'base_image and image_id are mutually exclusive')
    }

    for (const mount of parsed.mounts ?? []) {
      const path = mount.path ?? '/mnt/archil'

      if (path === '/' || RESERVED_MOUNTS.some((reserved) => covers(reserved, path))) {
        return failure(400, 'bad_request', `mount path ${path} is reserved`)
      }
    }

    if (
      [...this.sandboxes.values()].some((s) => s.name === parsed.name && s.status !== 'deleted')
    ) {
      return failure(409, 'sandbox_name_conflict', 'A sandbox with this name already exists')
    }

    const id = `0000000${this.next++}-7100-7000-8000-0123456789ab`
    const disk = mkdtempSync(join(tmpdir(), 'archil-fake-'))

    mkdirSync(join(disk, 'home'), { recursive: true })

    const sandbox: FakeSandbox = {
      id,
      name: parsed.name,
      status: 'pending',
      labels: parsed.labels ?? {},
      body: parsed,
      disk,
      checkpoint: null,
      memorySnapshot: false,
      starts: 1,
    }

    this.sandboxes.set(id, sandbox)

    if (url.searchParams.get('wait') === 'true') {
      sandbox.status = 'running'
    }

    return json(202, { success: true, data: this.wire(sandbox) })
  }

  /** States that end on their own move on when looked at. */
  private advance(sandbox: FakeSandbox): void {
    if (sandbox.status === 'pending') {
      sandbox.status = 'running'
    } else if (sandbox.status === 'stopping') {
      sandbox.status = 'stopped'
    }
  }

  private boot(sandbox: FakeSandbox): void {
    // A cold start consumes a pause's memory snapshot; the disk stays.
    sandbox.memorySnapshot = false
    sandbox.checkpoint = null
    sandbox.status = 'running'
    sandbox.starts += 1
  }

  private start(sandbox: FakeSandbox): Response {
    if (['stopping', 'pausing', 'deleting'].includes(sandbox.status)) {
      return failure(409, 'sandbox_stopping', 'Sandbox is still stopping; retry once it is stopped')
    }

    if (sandbox.status !== 'running' && sandbox.status !== 'pending') {
      this.boot(sandbox)
    }

    return json(200, { success: true, data: this.wire(sandbox) })
  }

  private stop(sandbox: FakeSandbox): Response {
    if (sandbox.status === 'pausing') {
      return failure(409, 'sandbox_pausing', 'A pause is already in progress')
    }

    if (sandbox.status !== 'running' && sandbox.status !== 'pending') {
      return json(200, { success: true, data: this.wire(sandbox) })
    }

    // In-flight processes get the guest's shutdown; the disk is checkpointed.
    for (const process of this.processes.values()) {
      if (process.sandboxId === sandbox.id && process.exit === null) {
        process.kill()
      }
    }

    this.closeSockets(sandbox.id)
    sandbox.status = 'stopping'
    sandbox.checkpoint = `chk-${this.next++}`

    return json(202, { success: true, data: this.wire(sandbox) })
  }

  private remove(sandbox: FakeSandbox): Response {
    if (!['stopped', 'exited', 'failed'].includes(sandbox.status)) {
      return failure(
        409,
        'sandbox_not_stopped',
        'The sandbox must be stopped, exited, or failed and have no child forks',
      )
    }

    sandbox.status = 'deleted'

    return json(204, null)
  }

  private connection(sandbox: FakeSandbox): Response {
    if (sandbox.status !== 'running') {
      return failure(409, 'sandbox_not_running', 'The sandbox is not running')
    }

    const token = `tok-${this.next++}`

    this.tokens.set(token, sandbox.id)

    const endpoint = `wss://sandbox.fake.archil.test/connect/${sandbox.id}`

    return json(200, {
      success: true,
      data: {
        url: `${endpoint}?token=${token}`,
        endpoint,
        token,
        expires_at: '2026-12-06T13:00:00Z',
      },
    })
  }

  private portToken(sandbox: FakeSandbox, text: string | null): Response {
    const parsed = portTokenBody.safeParse(JSON.parse(text ?? '{}'))

    if (!parsed.success) {
      return failure(400, 'bad_request', 'Invalid request body')
    }

    const token = `port-${this.next++}`
    const id = this.next.toString(16).padStart(64, '0')

    this.portTokens.set(token, { sandboxId: sandbox.id, port: parsed.data.port })

    return json(201, {
      success: true,
      data: {
        id,
        port: parsed.data.port,
        created_at: '2026-12-06T12:00:00Z',
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        hostname: `${parsed.data.port}-${sandbox.id}.fake.archil.app`,
        token,
      },
    })
  }

  /**
   * Closes every process connection to a sandbox, as a connection Archil lets go mid-command
   * does, leaving its processes running to be attached to again.
   */
  dropConnections(sandboxId: string): void {
    this.closeSockets(sandboxId)
  }

  private closeSockets(sandboxId: string): void {
    for (const socket of this.sockets) {
      if (socket.sandboxId === sandboxId) {
        socket.close()
        this.sockets.delete(socket)
      }
    }
  }

  readonly openSocket: OpenProcessSocket = async (url, protocols) => {
    const sandboxId = new URL(url).pathname.split('/').at(-1) ?? ''
    const offered = protocols.find((protocol) => protocol.startsWith(TOKEN_SUBPROTOCOL_PREFIX))
    const token = offered?.slice(TOKEN_SUBPROTOCOL_PREFIX.length) ?? ''

    if (!protocols.includes(PROCESS_PROTOCOL) || this.tokens.get(token) !== sandboxId) {
      throw new Error('Archil process connection failed')
    }

    if (this.sandboxes.get(sandboxId)?.status !== 'running') {
      throw new Error('Archil process connection failed')
    }

    const socket = new FakeSocket(sandboxId, (from, data) => this.receive(from, data))

    this.sockets.add(socket)

    return socket
  }

  private receive(socket: FakeSocket, data: Uint8Array): void {
    const frame = fromBinary(ClientFrameSchema, data)
    const channelId = frame.channelId
    const body = frame.body

    switch (body.case) {
      case 'start':
        this.startProcess(socket, channelId, body.value.command, {
          cwd: body.value.cwd,
          env: body.value.env,
          terminal: body.value.terminal ?? null,
        })

        return

      case 'attach': {
        const process = this.processes.get(body.value.processId)

        if (process === undefined) {
          socket.frame(channelId, {
            case: 'error',
            value: { code: 'not_found', message: 'process not found' },
          })

          return
        }

        socket.frame(channelId, { case: 'attached', value: { processId: process.id } })
        this.follow(process, socket, channelId, Number(body.value.offset))

        return
      }

      case 'kill': {
        const process = this.processes.get(body.value.processId)

        if (process === undefined) {
          socket.frame(channelId, {
            case: 'error',
            value: { code: 'not_found', message: 'process not found' },
          })

          return
        }

        process.kill()
        socket.frame(channelId, { case: 'killed', value: {} })

        return
      }

      case 'resize': {
        const process = this.processes.get(body.value.processId)

        if (process !== undefined && body.value.terminal !== undefined) {
          process.terminal = { cols: body.value.terminal.cols, rows: body.value.terminal.rows }
        }

        socket.frame(channelId, { case: 'resized', value: {} })

        return
      }

      case 'stdin':
      case 'closeStdin':
      case 'detach':
      case 'windowUpdate':
        this.onChannel(socket, channelId, body)

        return
      case 'exec':
      case undefined:
        return
    }
  }

  private followerOf(socket: FakeSocket, channelId: number) {
    for (const process of this.processes.values()) {
      for (const follower of process.followers) {
        if (follower.socket === socket && follower.channelId === channelId) {
          return { process, follower }
        }
      }
    }

    return null
  }

  private onChannel(
    socket: FakeSocket,
    channelId: number,
    body: Extract<
      ReturnType<typeof fromBinary<typeof ClientFrameSchema>>['body'],
      { case: 'stdin' | 'closeStdin' | 'detach' | 'windowUpdate' }
    >,
  ): void {
    const found = this.followerOf(socket, channelId)

    if (found === null) {
      return
    }

    const { process, follower } = found

    switch (body.case) {
      case 'stdin':
        process.stdin.push(body.value)

        // Credit back for what was taken in.
        socket.frame(channelId, {
          case: 'windowUpdate',
          value: { bytes: Math.max(body.value.length, MIN_DATA_COST) },
        })

        process.wake()

        return
      case 'closeStdin':
        process.stdinClosed = true
        process.wake()

        return
      case 'detach':
        follower.detached = true
        process.followers.delete(follower)
        socket.frame(channelId, { case: 'detached', value: {} })

        return
      case 'windowUpdate':
        follower.credit += body.value.bytes
        this.flush(process, follower)

        return
    }
  }

  private follow(
    process: FakeProcess,
    socket: FakeSocket,
    channelId: number,
    offset: number,
  ): void {
    const follower: Follower = {
      socket,
      channelId,
      credit: INITIAL_WINDOW,
      sentTo: offset,
      detached: false,
    }

    process.followers.add(follower)
    this.flush(process, follower)
  }

  /** Sends what the follower has not had yet, as far as its window allows, then the exit. */
  private flush(process: FakeProcess, follower: Follower): void {
    for (const entry of process.log) {
      const end = entry.offset + entry.data.length

      if (end <= follower.sentTo) {
        continue
      }

      const start = Math.max(entry.offset, follower.sentTo)
      const data = entry.data.subarray(start - entry.offset)
      const cost = Math.max(data.length, MIN_DATA_COST)

      if (cost > follower.credit) {
        return
      }

      follower.credit -= cost
      follower.sentTo = end

      follower.socket.frame(follower.channelId, {
        case: entry.stream,
        value: { offset: BigInt(start), data },
      })
    }

    if (process.exit !== null && follower.sentTo >= process.cursor) {
      follower.socket.frame(follower.channelId, {
        case: 'exit',
        value: {
          status: process.exit.status,
          exitCode: process.exit.exitCode,
          cursor: BigInt(process.cursor),
        },
      })

      process.followers.delete(follower)
    }
  }

  private startProcess(
    socket: FakeSocket,
    channelId: number,
    command: string,
    options: {
      cwd: string | undefined
      env: Readonly<Record<string, string>>
      terminal: { cols: number; rows: number } | null
    },
  ): void {
    const sandbox = this.sandboxes.get(socket.sandboxId)

    if (sandbox === undefined || sandbox.status !== 'running') {
      socket.frame(channelId, {
        case: 'error',
        value: { code: 'session_rejected', message: 'sandbox is not here' },
      })

      return
    }

    this.commands.push({ sandboxId: sandbox.id, command })

    const id = `proc-${this.next++}`

    const process: FakeProcess = {
      id,
      sandboxId: sandbox.id,
      log: [],
      cursor: 0,
      exit: null,
      followers: new Set(),
      stdin: [],
      stdinClosed: false,
      wake: () => {},
      kill: () => {},
      terminal: options.terminal,
    }

    this.processes.set(id, process)
    socket.frame(channelId, { case: 'started', value: { processId: id } })
    this.follow(process, socket, channelId, 0)
    void this.execute(sandbox, process, command, options)
  }

  private append(process: FakeProcess, stream: 'stdout' | 'stderr', data: Uint8Array): void {
    for (let at = 0; at < data.length; at += MAX_DATA) {
      const piece = data.slice(at, at + MAX_DATA)

      process.log.push({ stream, offset: process.cursor, data: piece })
      process.cursor += piece.length
    }

    for (const follower of process.followers) {
      this.flush(process, follower)
    }
  }

  private async execute(
    sandbox: FakeSandbox,
    process: FakeProcess,
    command: string,
    options: { cwd: string | undefined; env: Readonly<Record<string, string>> },
  ): Promise<void> {
    const home = join(sandbox.disk, 'home')

    const child = Bun.spawn(['sh', '-c', command], {
      cwd: options.cwd !== undefined && options.cwd !== '' ? options.cwd : sandbox.disk,
      env: {
        PATH: Bun.env.PATH ?? '/usr/bin:/bin',
        ...sandbox.body.env,
        ...options.env,
        HOME: home,
      },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      // Its own process group, so a kill reaches whatever the shell started too, as a kill
      // inside a VM ends the process's children.
      detached: true,
    })

    const ended = { killed: false }

    process.kill = () => {
      ended.killed = true

      try {
        globalThis.process.kill(-child.pid, 'SIGKILL')
      } catch {
        // The group is gone already.
        child.kill('SIGKILL')
      }
    }

    const feed = async () => {
      for (;;) {
        const chunk = process.stdin.shift()

        if (chunk !== undefined) {
          void child.stdin.write(chunk)

          continue
        }

        if (process.stdinClosed) {
          void child.stdin.end()

          return
        }

        await new Promise<void>((resolve) => {
          process.wake = resolve
        })
      }
    }

    const readers = [child.stdout.getReader(), child.stderr.getReader()] as const

    const pipe = async (
      reader: ReadableStreamDefaultReader<Uint8Array>,
      name: 'stdout' | 'stderr',
    ) => {
      for (;;) {
        const next = await reader.read()

        if (next.done) {
          return
        }

        this.append(process, name, next.value)
      }
    }

    void feed().catch(() => {})

    const piped = Promise.all([pipe(readers[0], 'stdout'), pipe(readers[1], 'stderr')]).catch(
      () => {},
    )

    // The process's exit decides when it has ended, not its pipes: a process it left behind can
    // hold them open (on Linux, a shell that forked its command and was killed). What is still
    // in them is read for a moment, then they are let go.
    const code = await child.exited

    await Promise.race([piped, new Promise((resolve) => setTimeout(resolve, 100))])

    for (const reader of readers) {
      void reader.cancel().catch(() => {})
    }

    process.exit = ended.killed
      ? { status: Exit_Status.CANCELLED }
      : { status: Exit_Status.COMPLETED, exitCode: code }

    for (const follower of process.followers) {
      this.flush(process, follower)
    }
  }

  /** Everything a sandbox's commands printed, for tests that look at it directly. */
  outputOf(processId: string): Uint8Array {
    return concat((this.processes.get(processId)?.log ?? []).map((entry) => entry.data))
  }
}
