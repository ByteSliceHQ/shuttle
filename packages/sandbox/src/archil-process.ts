import {
  ClientFrameSchema,
  Exit_Status,
  Limits,
  ServerFrameSchema,
  type ServerFrame,
} from '@archildata/api-types/process'
import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf'

import { ARCHIL_LIMITS, ArchilTimeoutError, within, type ArchilLimits } from './archil-deadline'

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
  /** Throws when the socket is closed or closing, whether or not its close event has arrived. */
  send(data: Uint8Array): void
  close(): void
  onMessage(listener: (data: Uint8Array) => void): void
  onClose(listener: () => void): void
}

/**
 * Opens a socket to `url` offering `protocols`, resolving once it is open. One that is not open
 * when `signal` is aborted is given up on, and closed.
 */
export type OpenProcessSocket = (
  url: string,
  protocols: readonly string[],
  signal: AbortSignal,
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
export const openWebSocket: OpenProcessSocket = async (url, protocols, signal) => {
  const socket = new WebSocket(url, [...protocols])
  const giveUp = () => socket.close()

  signal.addEventListener('abort', giveUp, { once: true })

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
  }).finally(() => signal.removeEventListener('abort', giveUp))

  return {
    protocol: socket.protocol,
    send: (data) => {
      // A closing socket drops what it is given without a word, so say so for it.
      if (socket.readyState >= WebSocket.CLOSING) {
        throw new Error('Archil process connection is closed')
      }

      socket.send(data)
    },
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
  /**
   * Called with each piece of output, in order, one at a time: the next waits for a returned
   * promise to settle. Flow-control credit goes back to Archil once a piece has been taken, so a
   * slow reader slows the process's output instead of piling it up in memory.
   */
  readonly onOutput?: OutputHandler
}

/** Takes one piece of output. A rejection fails the process and detaches from it. */
export type OutputHandler = (chunk: ProcessChunk) => void | Promise<void>

export interface AttachOptions {
  /** Output before this offset has been read already and is not delivered again. */
  readonly offset: number
  readonly onOutput?: OutputHandler
}

/** A process in a sandbox, followed over one channel. */
export interface SandboxProcess {
  readonly id: string
  /**
   * Sends bytes to its stdin. Resolves once they are on the socket. When the connection is lost
   * first it rejects: with `ProcessConnectionLost` if no input went out on this connection, so
   * all of it can be sent again after an `attach`, or with `ProcessInputLost` if some did.
   */
  write(data: Uint8Array): Promise<void>
  /** Sends end of input. Resolves once it is on the socket, and rejects as `write` does. */
  closeStdin(): Promise<void>
  /** Resolves when it exits. Rejects when the connection is lost first. */
  wait(): Promise<ProcessExit>
  /** The offset after the last byte delivered, for `attach`. */
  cursor(): number
  /**
   * Stops following it and leaves it running. Its output ends cleanly once Archil confirms, and
   * `wait` then rejects with "Process is disconnected", since it did not exit.
   */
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

/**
 * The connection a process was followed on went away before the process exited: the socket
 * closed, the runtime drained it, or Archil let the channel go unasked. The process may still be
 * running, and `attach` follows it again from the offset already taken.
 */
export class ProcessConnectionLost extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProcessConnectionLost'
  }
}

/**
 * The connection went away after some of a process's input was sent and before the end of it was.
 * Archil does not say how much of its input a process received, so sending the rest could skip
 * bytes and sending it all could repeat them.
 */
export class ProcessInputLost extends Error {
  constructor(options?: ErrorOptions) {
    super(
      'Archil process connection closed while sending input; the process may not have received all of its input',
      options,
    )

    this.name = 'ProcessInputLost'
  }
}

/** One socket and its channels. */
class Connection {
  private readonly channels = new Map<number, ChannelListener>()
  private next = 1
  private draining = false
  private closedWith: Error | null = null

  constructor(private readonly socket: ProcessSocket) {
    const lost = new ProcessConnectionLost('Archil process connection closed before exit')

    socket.onMessage((data) => this.receive(data))
    socket.onClose(() => this.close(lost))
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

  /**
   * Puts a frame on the socket, or throws why the connection closed. A send can be what finds the
   * socket gone, before its close event arrives; the connection is lost from then on.
   */
  send(channelId: number, body: ClientBody): void {
    if (this.closedWith !== null) {
      throw this.closedWith
    }

    const frame = toBinary(ClientFrameSchema, create(ClientFrameSchema, { channelId, body }))

    try {
      this.socket.send(frame)
    } catch (cause) {
      const lost = new ProcessConnectionLost('Archil process connection closed before exit', {
        cause,
      })

      this.close(lost)

      throw lost
    }
  }

  release(channelId: number): void {
    this.channels.delete(channelId)

    if (this.draining && this.channels.size === 0) {
      this.close(new ProcessConnectionLost('Archil process connection drained'))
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
          this.close(new ProcessConnectionLost('Archil process connection drained'))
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
  /** Whether any stdin went out on this channel, which leaves what the process received unknown. */
  private inputSent = false
  /** Why input can no longer be sent, when the channel ended other than by the process's exit. */
  private inputFailure: Error | null = null
  private state: 'open' | 'closing' | 'closed' = 'open'
  /** Whether this side asked to detach, which makes Archil's `detached` a clean end. */
  private detaching = false
  /** Output received and not yet taken by `onOutput`, with what each piece cost. */
  private readonly pending: { chunk: ProcessChunk; cost: number }[] = []
  private delivering = false
  /** The exit, held until the output before it has been taken. */
  private exitReport: ProcessExit | null = null
  readonly ready = deferred<string>()
  private readonly exited = deferred<ProcessExit>()

  constructor(
    private readonly connection: Connection,
    readonly channelId: number,
    offset: number,
    private readonly expected: 'started' | 'attached',
    private readonly onOutput: OutputHandler | undefined,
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

        this.exitReport = {
          status,
          exitCode: body.value.exitCode ?? null,
          reason: body.value.exitReason ?? null,
          cursor: Number(body.value.cursor),
        }

        this.finish(null)
        this.settle()

        return
      }

      case 'error':
        this.fail(new ProcessError(body.value.code, body.value.message))

        return
      case 'detached':
        this.released()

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
    this.ready.reject(reason)
    this.exited.reject(reason)
    this.end(reason)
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
    if (end <= this.delivered || this.onOutput === undefined) {
      this.delivered = Math.max(this.delivered, end)
      this.release(cost)

      return
    }

    this.pending.push({
      chunk: { stream, offset: this.delivered, data: data.subarray(this.delivered - offset) },
      cost,
    })

    this.delivered = end
    void this.deliver()
  }

  /** Hands queued output to `onOutput` one piece at a time, returning credit as each is taken. */
  private async deliver(): Promise<void> {
    if (this.delivering) {
      return
    }

    this.delivering = true

    try {
      for (;;) {
        const next = this.pending.shift()

        if (next === undefined) {
          break
        }

        try {
          await this.onOutput?.(next.chunk)
        } catch (cause) {
          this.pending.length = 0
          this.fail(cause instanceof Error ? cause : new Error('The output handler failed'))

          return
        }

        this.release(next.cost)
      }
    } finally {
      this.delivering = false
    }

    this.settle()
  }

  /** Reports the exit once Archil has sent it and every piece of output before it was taken. */
  private settle(): void {
    if (this.exitReport !== null && this.pending.length === 0 && !this.delivering) {
      this.exited.resolve(this.exitReport)
    }
  }

  /**
   * Archil let the channel go. After this side's own detach that is the clean end of the
   * stream; unasked, the process was lost before it exited, as Archil's SDK reads it.
   */
  private released(): void {
    if (this.detaching) {
      this.pending.length = 0
      this.ready.reject(new Error('Process connection closed before ready'))

      const disconnected = new Error('Process is disconnected')

      this.exited.reject(disconnected)
      this.finish(disconnected)

      return
    }

    const reason =
      this.id === ''
        ? new ProcessConnectionLost('Process connection closed before ready')
        : new ProcessConnectionLost('Process connection closed before exit')

    this.ready.reject(reason)
    this.exited.reject(new ProcessConnectionLost('Process connection closed before exit'))
    this.finish(reason)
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

  /** Whether `body` went out. When it did not, the channel has ended. */
  private send(body: ClientBody): boolean {
    try {
      this.connection.send(this.channelId, body)

      return true
    } catch (cause) {
      this.fail(cause instanceof Error ? cause : new Error('Archil process connection failed'))

      return false
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.inputFailure !== null) {
      throw this.inputFailure
    }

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
    if (this.closingStdin === null) {
      if (this.inputFailure !== null) {
        throw this.inputFailure
      }

      if (this.state !== 'open') {
        return
      }

      this.closingStdin = deferred<void>()
      this.pump()
    }

    await this.closingStdin.promise
  }

  /** Sends queued stdin while the runtime has credit for it, then end of input if asked. */
  private pump(): void {
    while (this.state === 'open') {
      const head = this.queued[0]

      if (head === undefined || this.sendCredit < dataCost(head.data.length)) {
        break
      }

      // Still queued while it is sent, so a send that fails rejects it with the rest.
      if (!this.send({ case: 'stdin', value: head.data })) {
        return
      }

      this.inputSent = true
      this.queued.shift()
      this.sendCredit -= dataCost(head.data.length)
      head.sent.resolve()
    }

    if (this.queued.length === 0 && this.closingStdin !== null && this.state === 'open') {
      if (this.send({ case: 'closeStdin', value: {} })) {
        this.closingStdin.resolve()
      }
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
    this.detaching = true
    this.send({ case: 'detach', value: {} })
  }

  private fail(reason: Error): void {
    const following = this.state === 'open'

    // Settled before the detach: a detach that finds the connection gone would otherwise report
    // that as the reason.
    this.ready.reject(reason)
    this.exited.reject(reason)

    if (!this.end(reason)) {
      return
    }

    if (following) {
      try {
        this.connection.send(this.channelId, { case: 'detach', value: {} })
      } catch {
        // The connection is gone; nothing is left to detach from.
      }
    }

    this.connection.release(this.channelId)
  }

  private finish(reason: Error | null): void {
    if (this.end(reason)) {
      this.connection.release(this.channelId)
    }
  }

  /**
   * Ends the channel and settles the input still waiting: a null `reason` is the process's exit,
   * after which it needs none. False when the channel had ended already.
   */
  private end(reason: Error | null): boolean {
    if (this.state === 'closed') {
      return false
    }

    this.state = 'closed'

    this.inputFailure =
      reason instanceof ProcessConnectionLost && this.inputSent
        ? new ProcessInputLost({ cause: reason })
        : reason

    for (const item of this.queued.splice(0)) {
      item.sent.reject(this.inputFailure ?? new Error('The process exited'))
    }

    if (this.inputFailure === null) {
      this.closingStdin?.resolve()
    } else {
      this.closingStdin?.reject(this.inputFailure)
    }

    return true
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
 *
 * Every request ends within its limit. One that Archil does not answer fails with
 * `ArchilTimeoutError` and takes its connection with it, so the next is made on a new one; other
 * processes on that connection are lost to it, and can be attached to again.
 */
export class SandboxProcesses {
  private connection: Connection | null = null
  private opening: Promise<Connection> | null = null

  constructor(
    private readonly endpoint: () => Promise<ProcessEndpoint>,
    private readonly openSocket: OpenProcessSocket = openWebSocket,
    private readonly limits: ArchilLimits = ARCHIL_LIMITS,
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

  /** Gives up on the connection in use, as when a process on it is never heard from again. */
  abandon(cause: Error): void {
    if (this.connection !== null) {
      this.drop(this.connection, cause)
    }
  }

  /** Closes every connection. Processes keep running in the sandbox. */
  close(): void {
    this.connection?.close(new Error('Archil process connection closed'))
    this.connection = null
  }

  private async connect(
    expected: 'started' | 'attached',
    offset: number,
    onOutput: OutputHandler | undefined,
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

        await this.answered(
          connection,
          expected === 'started' ? 'start a command, which may be running' : 'follow a command',
          channel.ready.promise,
        )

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
    await this.answered(connection, `${body.case} a command`, control.done.promise)
  }

  /** Waits for the answer to a request on `connection`, and drops the connection without one. */
  private async answered(
    connection: Connection,
    asked: string,
    answer: Promise<unknown>,
  ): Promise<void> {
    try {
      await within(this.limits.processMs, asked, () => answer)
    } catch (cause) {
      if (cause instanceof ArchilTimeoutError) {
        this.drop(connection, cause)
      }

      throw cause
    }
  }

  /** Gives up on a connection. What was followed on it can be attached to again. */
  private drop(connection: Connection, cause: Error): void {
    this.retire(connection)
    connection.close(new ProcessConnectionLost('Archil stopped answering', { cause }))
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

    const socket = await within(this.limits.openMs, 'open a process connection', (signal) =>
      this.openSocket(
        endpoint.url,
        [PROCESS_PROTOCOL, `${TOKEN_SUBPROTOCOL_PREFIX}${endpoint.token}`],
        signal,
      ),
    )

    if (socket.protocol !== PROCESS_PROTOCOL) {
      socket.close()

      throw new Error(`The sandbox does not speak the ${PROCESS_PROTOCOL} process protocol`)
    }

    const connection = new Connection(socket)

    this.connection = connection

    return connection
  }
}
