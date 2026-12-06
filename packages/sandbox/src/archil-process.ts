import {
  ClientFrameSchema,
  Exit_Status,
  Limits,
  ServerFrameSchema,
  type ServerFrame,
} from '@archildata/api-types/process'
import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf'

/**
 * Archil's process protocol, `archil.connect.v2`, written for a Cloudflare Worker or Durable
 * Object as much as for Bun.
 *
 * Processes run on channels multiplexed over one WebSocket. Each frame is a protobuf message
 * (`ClientFrame` up, `ServerFrame` down, from `@archildata/api-types/process`). The socket's URL
 * and token come from `POST /api/sandboxes/{sid}/connections`; the token travels as a
 * subprotocol, `archil.token.<token>`, beside the protocol's own name, so it stays out of
 * request-line logs. Output carries a byte offset, so a process can be attached to again from
 * where a reader left off.
 *
 * Sources: Archil's SDK, `packages/disk/src/process-core.ts` and `process-connection.ts`, and its
 * shared spec, `spec/process.json` (protocol name, token prefix, channel limit) and
 * `spec/scenarios/process/`. Flow control follows `Limits` in `process.proto`.
 */

export const PROCESS_PROTOCOL = 'archil.connect.v2'
export const TOKEN_SUBPROTOCOL_PREFIX = 'archil.token.'

/** Channels one connection carries at once (`spec/process.json`, `maxChannels`). */
const MAX_CHANNELS = 128

const MAX_DATA: number = Limits.MAX_DATA_BYTES
const INITIAL_WINDOW: number = Limits.INITIAL_WINDOW
const MIN_DATA_COST: number = Limits.MIN_DATA_COST

/** What a data frame costs against a channel's window. */
function dataCost(length: number): number {
  return Math.max(length, MIN_DATA_COST)
}

/** The runtime's answer when a connection's host no longer holds the sandbox. Safe to retry. */
const SESSION_REJECTED = 'session_rejected'

/** A WebSocket as this client uses it, so tests and other runtimes can supply their own. */
export interface ProcessSocket {
  /** The subprotocol the server chose. */
  readonly protocol: string
  send(data: Uint8Array): void
  close(): void
  onMessage(listener: (data: Uint8Array) => void): void
  onClose(listener: () => void): void
}

/** Opens a socket to `url` offering `protocols`, resolving once it is open. */
export type OpenProcessSocket = (
  url: string,
  protocols: readonly string[],
) => Promise<ProcessSocket>

/** Where a connection goes: the control plane hands these out per sandbox. */
export interface ProcessEndpoint {
  readonly url: string
  readonly token: string
}

function isArrayBuffer(value: ArrayBuffer | ArrayBufferView | Blob | string): value is ArrayBuffer {
  return value instanceof ArrayBuffer
}

/**
 * The standard `WebSocket`: in a Worker, an outbound socket; in Bun, Bun's. Binary messages are
 * asked for as `ArrayBuffer`.
 */
export const openWebSocket: OpenProcessSocket = async (url, protocols) => {
  const socket = new WebSocket(url, [...protocols])

  socket.binaryType = 'arraybuffer'

  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })

    socket.addEventListener('error', () => reject(new Error('Archil process connection failed')), {
      once: true,
    })

    socket.addEventListener(
      'close',
      () => reject(new Error('Archil process connection closed before opening')),
      { once: true },
    )
  })

  return {
    protocol: socket.protocol,
    send: (data) => socket.send(data),
    close: () => {
      if (socket.readyState < WebSocket.CLOSING) {
        socket.close()
      }
    },
    onMessage: (listener) => {
      socket.addEventListener('message', (event: MessageEvent<ArrayBuffer | string>) => {
        const data = event.data

        if (isArrayBuffer(data)) {
          listener(new Uint8Array(data))
        }
      })
    },
    onClose: (listener) => {
      socket.addEventListener('close', () => listener(), { once: true })
      socket.addEventListener('error', () => listener(), { once: true })
    },
  }
}

export type ProcessStream = 'stdout' | 'stderr'

/** A piece of a process's output, at its byte offset across both streams. */
export interface ProcessChunk {
  readonly stream: ProcessStream
  readonly offset: number
  readonly data: Uint8Array
}

export type ProcessStatus = 'completed' | 'failed' | 'cancelled' | 'timed_out'

export interface ProcessExit {
  readonly status: ProcessStatus
  /** Null when the process did not exit with a code of its own (killed, timed out). */
  readonly exitCode: number | null
  readonly reason: string | null
  /** The offset after the last byte of output, for attaching again. */
  readonly cursor: number
}

export interface StartOptions {
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string>>
  /** A terminal of this size; the process then has one output stream. */
  readonly terminal?: { readonly cols: number; readonly rows: number }
  readonly timeoutSeconds?: number
  /** Called with each piece of output as it arrives, in order. */
  readonly onOutput?: (chunk: ProcessChunk) => void
}

export interface AttachOptions {
  /** Output before this offset has been read already and is not delivered again. */
  readonly offset: number
  readonly onOutput?: (chunk: ProcessChunk) => void
}

/** A process in a sandbox, followed over one channel. */
export interface SandboxProcess {
  readonly id: string
  /** Sends bytes to its stdin. Resolves once they are on the socket. */
  write(data: Uint8Array): Promise<void>
  /** Sends end of input. */
  closeStdin(): Promise<void>
  /** Resolves when it exits. Rejects when the connection is lost first. */
  wait(): Promise<ProcessExit>
  /** The offset after the last byte delivered, for `attach`. */
  cursor(): number
  /** Stops following it and leaves it running. */
  detach(): void
}

const EXIT_STATUSES: Partial<Record<Exit_Status, ProcessStatus>> = {
  [Exit_Status.COMPLETED]: 'completed',
  [Exit_Status.FAILED]: 'failed',
  [Exit_Status.CANCELLED]: 'cancelled',
  [Exit_Status.TIMED_OUT]: 'timed_out',
}

type ClientBody = NonNullable<MessageInitShape<typeof ClientFrameSchema>['body']>
type ServerBody = ServerFrame['body']

/** What a channel tells whoever opened it. */
interface ChannelListener {
  frame(body: ServerBody): void
  closed(reason: Error): void
}

/** One socket and its channels. */
class Connection {
  private readonly channels = new Map<number, ChannelListener>()
  private next = 1
  private draining = false
  private closedWith: Error | null = null

  constructor(private readonly socket: ProcessSocket) {
    socket.onMessage((data) => this.receive(data))
    socket.onClose(() => this.close(new Error('Archil process connection closed before exit')))
  }

  get canOpen(): boolean {
    return !this.draining && this.closedWith === null && this.channels.size < MAX_CHANNELS
  }

  open(listener: ChannelListener): number {
    const id = this.next

    this.next += 1
    this.channels.set(id, listener)

    return id
  }

  send(channelId: number, body: ClientBody): void {
    if (this.closedWith !== null) {
      throw this.closedWith
    }

    this.socket.send(toBinary(ClientFrameSchema, create(ClientFrameSchema, { channelId, body })))
  }

  release(channelId: number): void {
    this.channels.delete(channelId)

    if (this.draining && this.channels.size === 0) {
      this.close(new Error('Archil process connection drained'))
    }
  }

  private receive(data: Uint8Array): void {
    let frame: ServerFrame

    try {
      frame = fromBinary(ServerFrameSchema, data)
    } catch (cause) {
      this.close(new Error('Archil sent a process frame that could not be read', { cause }))

      return
    }

    if (frame.channelId === 0) {
      // The runtime asks a connection to take no new channels before it goes away. Other
      // connection messages come from newer runtimes and are ignored, as the protocol says.
      if (frame.body.case === 'drain') {
        this.draining = true

        if (this.channels.size === 0) {
          this.close(new Error('Archil process connection drained'))
        }
      }

      return
    }

    this.channels.get(frame.channelId)?.frame(frame.body)
  }

  close(reason: Error): void {
    if (this.closedWith !== null) {
      return
    }

    this.closedWith = reason
    this.draining = true

    for (const listener of this.channels.values()) {
      listener.closed(reason)
    }

    this.channels.clear()
    this.socket.close()
  }
}

/** A runtime error on a channel, with its code kept so callers can tell them apart. */
export class ProcessError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`)
    this.name = 'ProcessError'
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(reason: Error): void
}

function deferred<T>(): Deferred<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()

  // Followed by whoever asks; a rejection nobody asked about is not an unhandled one.
  promise.catch(() => {})

  return { promise, resolve, reject }
}

/** A process on one channel: its identity, output, stdin and exit. */
class ProcessChannel implements ChannelListener, SandboxProcess {
  id = ''
  private delivered: number
  private receiveCredit = INITIAL_WINDOW
  private consumed = 0
  private sendCredit = INITIAL_WINDOW
  private readonly queued: { data: Uint8Array; sent: Deferred<void> }[] = []
  private closingStdin: Deferred<void> | null = null
  private state: 'open' | 'closing' | 'closed' = 'open'
  readonly ready = deferred<string>()
  private readonly exited = deferred<ProcessExit>()

  constructor(
    private readonly connection: Connection,
    readonly channelId: number,
    offset: number,
    private readonly expected: 'started' | 'attached',
    private readonly onOutput: ((chunk: ProcessChunk) => void) | undefined,
  ) {
    this.delivered = offset
  }

  frame(body: ServerBody): void {
    switch (body.case) {
      case 'started':
      case 'attached':
        if (body.case !== this.expected) {
          this.fail(new Error('Archil answered with an unexpected process identity'))

          return
        }

        this.id = body.value.processId
        this.ready.resolve(this.id)

        return
      case 'windowUpdate':
        this.sendCredit += body.value.bytes
        this.pump()

        return
      case 'stdout':
      case 'stderr':
        this.output(body.case, Number(body.value.offset), body.value.data)

        return

      case 'exit': {
        const status = EXIT_STATUSES[body.value.status]

        if (status === undefined) {
          this.fail(new Error(`Archil reported an unknown exit status ${body.value.status}`))

          return
        }

        this.exited.resolve({
          status,
          exitCode: body.value.exitCode ?? null,
          reason: body.value.exitReason ?? null,
          cursor: Number(body.value.cursor),
        })

        this.finish(null)

        return
      }

      case 'error':
        this.fail(new ProcessError(body.value.code, body.value.message))

        return
      case 'detached':
        this.finish(new Error('Archil process detached'))

        return
      case 'killed':
      case 'resized':
      case 'drain':
      case undefined:
        // Answers to controls, which go on channels of their own, or a newer runtime's message.
        return
    }
  }

  closed(reason: Error): void {
    this.state = 'closed'
    this.ready.reject(reason)
    this.exited.reject(reason)

    for (const item of this.queued.splice(0)) {
      item.sent.reject(reason)
    }

    this.closingStdin?.reject(reason)
  }

  private output(stream: ProcessStream, offset: number, data: Uint8Array): void {
    const cost = dataCost(data.length)

    if (data.length > MAX_DATA || cost > this.receiveCredit) {
      this.fail(new Error('Archil sent more output than the channel allows'))

      return
    }

    this.receiveCredit -= cost

    const end = offset + data.length

    if (offset > this.delivered) {
      this.fail(new Error(`Archil output skipped from ${this.delivered} to ${offset}`))

      return
    }

    // Output before the offset asked for was read already, before an attach.
    if (end > this.delivered) {
      const fresh = data.subarray(this.delivered - offset)

      this.onOutput?.({ stream, offset: this.delivered, data: fresh })
      this.delivered = end
    }

    this.release(cost)
  }

  /** Hands credit back in batches, keeping half the window with the runtime. */
  private release(cost: number): void {
    this.consumed += cost

    if (this.consumed < INITIAL_WINDOW / 2 || this.state !== 'open') {
      return
    }

    const bytes = this.consumed

    this.consumed = 0
    this.receiveCredit += bytes
    this.send({ case: 'windowUpdate', value: { bytes } })
  }

  private send(body: ClientBody): void {
    try {
      this.connection.send(this.channelId, body)
    } catch (cause) {
      this.fail(cause instanceof Error ? cause : new Error('Archil process connection failed'))
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.state !== 'open' || this.closingStdin !== null) {
      throw new Error('The process no longer takes input')
    }

    const writes: Promise<void>[] = []

    for (let at = 0; at < data.length; at += MAX_DATA) {
      const sent = deferred<void>()

      this.queued.push({ data: data.subarray(at, at + MAX_DATA), sent })
      writes.push(sent.promise)
    }

    this.pump()
    await Promise.all(writes)
  }

  async closeStdin(): Promise<void> {
    if (this.state !== 'open') {
      return
    }

    this.closingStdin ??= deferred<void>()
    this.pump()
    await this.closingStdin.promise
  }

  /** Sends queued stdin while the runtime has credit for it, then end of input if asked. */
  private pump(): void {
    while (this.state === 'open') {
      const head = this.queued[0]

      if (head === undefined || this.sendCredit < dataCost(head.data.length)) {
        break
      }

      this.queued.shift()
      this.sendCredit -= dataCost(head.data.length)
      this.send({ case: 'stdin', value: head.data })
      head.sent.resolve()
    }

    if (this.queued.length === 0 && this.closingStdin !== null && this.state === 'open') {
      this.send({ case: 'closeStdin', value: {} })
      this.closingStdin.resolve()
    }
  }

  wait(): Promise<ProcessExit> {
    return this.exited.promise
  }

  cursor(): number {
    return this.delivered
  }

  detach(): void {
    if (this.state !== 'open') {
      return
    }

    this.state = 'closing'
    this.send({ case: 'detach', value: {} })
  }

  private fail(reason: Error): void {
    if (this.state === 'open') {
      this.state = 'closing'

      try {
        this.connection.send(this.channelId, { case: 'detach', value: {} })
      } catch {
        // The connection is gone; nothing is left to detach from.
      }
    }

    this.ready.reject(reason)
    this.exited.reject(reason)
    this.finish(reason)
  }

  private finish(reason: Error | null): void {
    if (this.state === 'closed') {
      return
    }

    this.state = 'closed'

    for (const item of this.queued.splice(0)) {
      item.sent.reject(reason ?? new Error('The process exited'))
    }

    this.closingStdin?.resolve()
    this.connection.release(this.channelId)
  }
}

/** A kill or a resize: one request on a channel of its own, confirmed or refused. */
class ControlChannel implements ChannelListener {
  readonly done = deferred<void>()

  constructor(
    private readonly connection: Connection,
    readonly channelId: number,
    private readonly expected: 'killed' | 'resized',
  ) {}

  frame(body: ServerBody): void {
    if (body.case === undefined) {
      return
    }

    if (body.case === this.expected) {
      this.done.resolve()
    } else if (body.case === 'error') {
      this.done.reject(new ProcessError(body.value.code, body.value.message))
    } else {
      this.done.reject(new Error(`Archil answered ${body.case} to ${this.expected}`))
    }

    this.connection.release(this.channelId)
  }

  closed(reason: Error): void {
    this.done.reject(reason)
  }
}

/**
 * The processes of one sandbox, over connections opened on demand and shared while they have
 * room. There is no fork, pause or resume here: this client only runs and follows processes.
 */
export class SandboxProcesses {
  private connection: Connection | null = null
  private opening: Promise<Connection> | null = null

  constructor(
    private readonly endpoint: () => Promise<ProcessEndpoint>,
    private readonly openSocket: OpenProcessSocket = openWebSocket,
  ) {}

  /** Starts `command` (a shell command line) and returns once it has started. */
  async run(command: string, options: StartOptions = {}): Promise<SandboxProcess> {
    return this.connect('started', 0, options.onOutput, (channel, connection) => {
      connection.send(channel.channelId, {
        case: 'start',
        value: {
          command,
          cwd: options.cwd,
          env: { ...options.env },
          terminal: options.terminal,
          timeoutSeconds:
            options.timeoutSeconds === undefined ? undefined : BigInt(options.timeoutSeconds),
        },
      })
    })
  }

  /** Follows a process again from `offset`, as after a reconnect. */
  async attach(processId: string, options: AttachOptions): Promise<SandboxProcess> {
    return this.connect('attached', options.offset, options.onOutput, (channel, connection) => {
      connection.send(channel.channelId, {
        case: 'attach',
        value: { processId, offset: BigInt(options.offset), shared: false },
      })
    })
  }

  async kill(processId: string): Promise<void> {
    await this.control('killed', { case: 'kill', value: { processId } })
  }

  async resize(processId: string, cols: number, rows: number): Promise<void> {
    await this.control('resized', {
      case: 'resize',
      value: { processId, terminal: { cols, rows } },
    })
  }

  /** Closes every connection. Processes keep running in the sandbox. */
  close(): void {
    this.connection?.close(new Error('Archil process connection closed'))
    this.connection = null
  }

  private async connect(
    expected: 'started' | 'attached',
    offset: number,
    onOutput: ((chunk: ProcessChunk) => void) | undefined,
    request: (channel: ProcessChannel, connection: Connection) => void,
  ): Promise<SandboxProcess> {
    for (let attempt = 0; ; attempt += 1) {
      const connection = await this.room()
      let channel: ProcessChannel | null = null

      const channelId = connection.open({
        frame: (body) => channel?.frame(body),
        closed: (reason) => channel?.closed(reason),
      })

      channel = new ProcessChannel(connection, channelId, offset, expected, onOutput)

      try {
        request(channel, connection)
        await channel.ready.promise

        return channel
      } catch (cause) {
        // A connection stays bound to the host the sandbox was on. Once it starts elsewhere that
        // runtime turns every new process away before it runs, so one more try is safe.
        if (attempt === 0 && cause instanceof ProcessError && cause.code === SESSION_REJECTED) {
          this.retire(connection)

          continue
        }

        throw cause
      }
    }
  }

  private async control(
    expected: 'killed' | 'resized',
    body: Extract<ClientBody, { case: 'kill' | 'resize' }>,
  ): Promise<void> {
    const connection = await this.room()
    let control: ControlChannel | null = null

    const channelId = connection.open({
      frame: (frame) => control?.frame(frame),
      closed: (reason) => control?.closed(reason),
    })

    control = new ControlChannel(connection, channelId, expected)
    connection.send(channelId, body)
    await control.done.promise
  }

  private retire(connection: Connection): void {
    if (this.connection === connection) {
      this.connection = null
    }
  }

  /** A connection with room for one more channel. */
  private async room(): Promise<Connection> {
    for (;;) {
      if (this.connection?.canOpen === true) {
        return this.connection
      }

      this.opening ??= this.open().finally(() => {
        this.opening = null
      })

      const opened = await this.opening

      if (opened.canOpen) {
        return opened
      }
    }
  }

  private async open(): Promise<Connection> {
    const endpoint = await this.endpoint()

    const socket = await this.openSocket(endpoint.url, [
      PROCESS_PROTOCOL,
      `${TOKEN_SUBPROTOCOL_PREFIX}${endpoint.token}`,
    ])

    if (socket.protocol !== PROCESS_PROTOCOL) {
      socket.close()

      throw new Error(`The sandbox does not speak the ${PROCESS_PROTOCOL} process protocol`)
    }

    const connection = new Connection(socket)

    this.connection = connection

    return connection
  }
}
