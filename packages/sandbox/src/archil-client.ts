import { z } from 'zod'

import { ARCHIL_LIMITS, ArchilTimeoutError, within, type ArchilLimits } from './archil-deadline'
import {
  openWebSocket,
  SandboxProcesses,
  type OpenProcessSocket,
  type ProcessEndpoint,
} from './archil-process'

/**
 * A client for Archil's control plane that runs in a Cloudflare Worker or Durable Object: plain
 * `fetch` with the API key as a bearer token, JSON in and out, every response parsed at the
 * boundary. Processes run over `SandboxProcesses` (`archil-process.ts`).
 *
 * It covers what a coding sandbox needs and nothing more: find, list, create, start, stop and delete a
 * sandbox, mint a private port token, and open process connections. It has no call that forks,
 * pauses, resumes, exposes a public port or reads a network policy back, and nothing it returns
 * carries a sandbox's disk checkpoint.
 *
 * Sources: Archil's API (`archil-openapi.yaml`, and `@archildata/api-types` for the fields the
 * saved spec predates: `labels`, `on_timeout`, the `name` list filter and the connection's
 * `endpoint` and `token`), and its SDK's retry rules (`spec/http.json`).
 *
 * Archil's own `disk` package does not run in workerd: its default build sees
 * `process.versions.node` and loads `undici` for every control-plane request, which a Worker does
 * not have, so the first call fails with `No such module "undici"`.
 */

/** Control-plane addresses per region, as Archil's SDK lists them (`packages/disk/src/regions.ts`). */
export const ARCHIL_REGIONS = {
  'aws-us-east-1': 'https://control.green.us-east-1.aws.prod.archil.com',
  'aws-us-west-2': 'https://control.green.us-west-2.aws.prod.archil.com',
  'aws-eu-west-1': 'https://control.green.eu-west-1.aws.prod.archil.com',
} satisfies Record<string, string>

/** The control plane of a region, or undefined for a region Archil runs no sandboxes in. */
export function archilRegionAddress(region: string): string | undefined {
  return Object.entries(ARCHIL_REGIONS).find(([name]) => name === region)?.[1]
}

export interface ArchilClientConfig {
  readonly apiKey: string
  /** One of `ARCHIL_REGIONS`. Ignored when `baseUrl` is given. */
  readonly region?: string
  /** The control plane's address, in place of the region's. */
  readonly baseUrl?: string
  readonly fetch?: (request: Request) => Promise<Response>
  readonly openSocket?: OpenProcessSocket
  /** Pause between polls and retries, in milliseconds. Tests make it small. */
  readonly pollMs?: number
  /** How long each kind of call may take. Tests make them small. */
  readonly limits?: ArchilLimits
}

export const SANDBOX_STATES = [
  'pending',
  'running',
  'pausing',
  'paused',
  'stopping',
  'stopped',
  'exited',
  'failed',
  'deleting',
  'deleted',
] as const

export type ArchilSandboxState = (typeof SANDBOX_STATES)[number]

/** What Shuttle reads of a sandbox. Its checkpoint is left out on purpose. */
export interface ArchilSandbox {
  readonly id: string
  readonly name: string
  readonly status: ArchilSandboxState
  readonly labels: Readonly<Record<string, string>>
}

const sandboxSchema = z
  .object({
    sandbox_id: z.string(),
    name: z.string(),
    status: z.enum(SANDBOX_STATES),
    labels: z.record(z.string(), z.string()).optional(),
  })
  .transform((wire): ArchilSandbox => ({
    id: wire.sandbox_id,
    name: wire.name,
    status: wire.status,
    labels: wire.labels ?? {},
  }))

const sandboxResponse = z.object({ data: sandboxSchema })

const sandboxListResponse = z.object({
  data: z.object({ sandboxes: z.array(sandboxSchema).optional() }),
  nextCursor: z.string().optional(),
})

const connectionResponse = z.object({
  data: z.object({ endpoint: z.string(), token: z.string() }),
})

const portTokenResponse = z.object({
  data: z.object({
    id: z.string(),
    port: z.number(),
    hostname: z.string(),
    token: z.string(),
    expires_at: z.string().optional(),
  }),
})

const errorBody = z.object({ error: z.string(), code: z.string().optional() })

/** A firewall rule that allows a host, IP or CIDR. */
export type ArchilAllowRule =
  | string
  | {
      readonly target: string
      readonly transform?: { readonly headers?: Readonly<Record<string, string>> }
      readonly forward_url?: string
    }

/** A sandbox's egress policy, as Archil's API spells it (`SandboxEgressPolicy`). */
export interface ArchilEgressPolicy {
  readonly default: 'allow' | 'deny'
  readonly allow?: readonly ArchilAllowRule[]
  readonly deny?: readonly string[]
  readonly drain_on_pause?: readonly string[]
}

/** A disk mounted into a sandbox (`SandboxMount`). */
export interface ArchilMount {
  readonly diskId: string
  readonly path: string
  readonly subdirectory?: string
  readonly readOnly?: boolean
  readonly conditional?: boolean
  readonly queueMs?: number
}

/** The image a sandbox boots: a public reference pinned by digest, or a built image's id. */
export type ArchilImage =
  | { readonly kind: 'reference'; readonly reference: string }
  | { readonly kind: 'built'; readonly imageId: string }

/** What to create. Every field is required: this client has no defaults of its own. */
export interface ArchilCreateRequest {
  readonly name: string
  readonly image: ArchilImage
  readonly vcpuCount: number
  readonly memoryMib: number
  readonly env: Readonly<Record<string, string>>
  readonly egress: ArchilEgressPolicy
  readonly mounts: readonly ArchilMount[]
  readonly labels: Readonly<Record<string, string>>
  readonly maxTtlSeconds: number
  /** Zero turns Archil's own idle timeout off. */
  readonly idleTtlSeconds: number
  readonly onTimeout: 'pause' | 'delete'
}

export interface ArchilPortToken {
  readonly id: string
  readonly port: number
  readonly hostname: string
  readonly token: string
  /** Milliseconds since the epoch, or null for a token that does not expire. */
  readonly expiresAt: number | null
}

/** An error the control plane answered with. */
export class ArchilApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message)
    this.name = 'ArchilApiError'
  }
}

/** Whether the failure says the sandbox, or the thing asked about, does not exist. */
export function isArchilNotFound(cause: Error): boolean {
  return cause instanceof ArchilApiError && cause.status === 404
}

/** Codes Archil answers when it has no room right now (`spec/http.json`, `throttledCodes`). */
const THROTTLED = new Set(['no_capacity', 'runtime_retryable'])

/** Statuses worth one more try for a request that changes nothing (`transientStatuses`). */
const TRANSIENT = new Set([429, 500, 502, 503, 504])

/** How long a call waits out a region with no capacity (`defaultMaxThrottleWaitSeconds`). */
const THROTTLE_WAIT_MS = 10_000

const MAX_RETRIES = 3

/** Longest wait for a sandbox to finish starting or stopping. */
const TRANSITION_TIMEOUT_MS = 180_000

function mountWire(mount: ArchilMount) {
  return {
    disk_id: mount.diskId,
    path: mount.path,
    subdirectory: mount.subdirectory,
    read_only: mount.readOnly ?? false,
    conditional: mount.conditional ?? false,
    queue_ms: mount.queueMs,
  }
}

function createWire(request: ArchilCreateRequest) {
  return {
    name: request.name,
    ...(request.image.kind === 'reference'
      ? { base_image: request.image.reference }
      : { image_id: request.image.imageId }),
    vcpu_count: request.vcpuCount,
    mem_size_mib: request.memoryMib,
    env: request.env,
    network: { egress: request.egress },
    mounts: request.mounts.map(mountWire),
    labels: request.labels,
    max_ttl_seconds: request.maxTtlSeconds,
    idle_ttl_seconds: request.idleTtlSeconds,
    on_timeout: request.onTimeout,
    // Services in the sandbox never publish hostnames of their own, and no port is public.
    enable_service_ingress: false,
    ports: [],
  }
}

export class ArchilClient {
  private readonly baseUrl: string
  private readonly send: (request: Request) => Promise<Response>
  private readonly openSocket: OpenProcessSocket
  private readonly pollMs: number
  readonly limits: ArchilLimits

  constructor(private readonly config: ArchilClientConfig) {
    const baseUrl =
      config.baseUrl ??
      (config.region === undefined ? undefined : archilRegionAddress(config.region))

    if (baseUrl === undefined) {
      throw new Error(
        `Archil has no region called ${config.region ?? '(none)'}. Use one of ${Object.keys(ARCHIL_REGIONS).join(', ')}.`,
      )
    }

    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.send = config.fetch ?? ((request) => fetch(request))
    this.openSocket = config.openSocket ?? openWebSocket
    this.pollMs = config.pollMs ?? 500
    this.limits = config.limits ?? ARCHIL_LIMITS
  }

  /** The sandbox with this name, or null when there is none. */
  async findSandbox(name: string): Promise<ArchilSandbox | null> {
    let cursor: string | undefined

    for (;;) {
      const query = new URLSearchParams({ name, limit: '100' })

      if (cursor !== undefined) {
        query.set('cursor', cursor)
      }

      const page = await this.request(
        'GET',
        `/api/sandboxes?${query.toString()}`,
        sandboxListResponse,
      )

      // A control plane older than the name filter ignores it, so the name is checked here too.
      const found = (page.data.sandboxes ?? []).find((sandbox) => sandbox.name === name)

      if (found !== undefined) {
        return found
      }

      if (page.nextCursor === undefined || page.nextCursor === cursor) {
        return null
      }

      cursor = page.nextCursor
    }
  }

  /** Every sandbox that carries all of `labels`, oldest first. */
  async listSandboxes(labels: Readonly<Record<string, string>>): Promise<ArchilSandbox[]> {
    const wanted = Object.entries(labels)
    const found: ArchilSandbox[] = []
    let cursor: string | undefined

    for (;;) {
      const query = new URLSearchParams({ limit: '100' })

      for (const [key, value] of wanted) {
        query.append('label', `${key}=${value}`)
      }

      if (cursor !== undefined) {
        query.set('cursor', cursor)
      }

      const page = await this.request(
        'GET',
        `/api/sandboxes?${query.toString()}`,
        sandboxListResponse,
      )

      // Checked here too: a caller may delete what it is given.
      found.push(
        ...(page.data.sandboxes ?? []).filter((sandbox) =>
          wanted.every(([key, value]) => sandbox.labels[key] === value),
        ),
      )

      if (page.nextCursor === undefined || page.nextCursor === cursor) {
        return found
      }

      cursor = page.nextCursor
    }
  }

  /** The sandbox, or null when it does not exist. */
  async getSandbox(id: string): Promise<ArchilSandbox | null> {
    try {
      return (
        await this.request('GET', `/api/sandboxes/${encodeURIComponent(id)}`, sandboxResponse)
      ).data
    } catch (cause) {
      if (cause instanceof Error && isArchilNotFound(cause)) {
        return null
      }

      throw cause
    }
  }

  /**
   * Creates the sandbox and waits until it runs. A name already taken means it was created
   * already, by an earlier attempt or a concurrent one, so that sandbox is returned instead. When
   * Archil never answers, it may have made the sandbox all the same: it is looked for by name, and
   * never asked for twice.
   */
  async createSandbox(request: ArchilCreateRequest): Promise<ArchilSandbox> {
    try {
      const created = (
        await this.request(
          'POST',
          '/api/sandboxes?wait=true',
          sandboxResponse,
          JSON.stringify(createWire(request)),
          this.limits.transitionMs,
        )
      ).data

      return await this.settle(created.id, 'pending')
    } catch (cause) {
      const maybeMade =
        cause instanceof ArchilTimeoutError ||
        (cause instanceof ArchilApiError && cause.code === 'sandbox_name_conflict')

      const existing = maybeMade ? await this.findSandbox(request.name) : null

      if (existing !== null) {
        return this.settle(existing.id, 'pending')
      }

      throw cause
    }
  }

  /**
   * Cold-starts a sandbox from its disk and waits until it runs. Archil discards a paused
   * sandbox's memory snapshot when it is started this way, so this never resumes anything.
   */
  async startSandbox(id: string): Promise<ArchilSandbox> {
    const started = (
      await this.request(
        'POST',
        `/api/sandboxes/${encodeURIComponent(id)}/start?wait=true`,
        sandboxResponse,
        undefined,
        this.limits.transitionMs,
      )
    ).data

    return this.settle(started.id, 'pending')
  }

  /** Shuts the guest down, keeping its disk, and waits until it has stopped. */
  async stopSandbox(id: string): Promise<ArchilSandbox> {
    const stopping = (
      await this.request('POST', `/api/sandboxes/${encodeURIComponent(id)}/stop`, sandboxResponse)
    ).data

    return this.settle(stopping.id, 'stopping')
  }

  /** Deletes a stopped sandbox and its disk. Nothing is left for it to come back from. */
  async deleteSandbox(id: string): Promise<void> {
    await this.request('DELETE', `/api/sandboxes/${encodeURIComponent(id)}`, z.null())
  }

  /** A token for private HTTP access to one port, sent in `X-Archil-Token`. */
  async createPortToken(id: string, port: number, ttl: string): Promise<ArchilPortToken> {
    const token = (
      await this.request(
        'POST',
        `/api/sandboxes/${encodeURIComponent(id)}/port-tokens`,
        portTokenResponse,
        JSON.stringify({ port, ttl }),
      )
    ).data

    return {
      id: token.id,
      port: token.port,
      hostname: token.hostname,
      token: token.token,
      expiresAt: token.expires_at === undefined ? null : Date.parse(token.expires_at),
    }
  }

  /**
   * Sends a request to a sandbox's port hostname, over the same transport as the API. What answers
   * is a person's own server, which may take as long as it likes, so this has no limit here.
   */
  sendToPort(request: Request): Promise<Response> {
    return this.send(request)
  }

  /** The sandbox's processes, over connections opened when first needed. */
  processes(id: string): SandboxProcesses {
    return new SandboxProcesses(() => this.connection(id), this.openSocket, this.limits)
  }

  private async connection(id: string): Promise<ProcessEndpoint> {
    const { data } = await this.request(
      'POST',
      `/api/sandboxes/${encodeURIComponent(id)}/connections`,
      connectionResponse,
    )

    return { url: data.endpoint, token: data.token }
  }

  /** Polls the sandbox while it is in `passing`, the state it leaves on its own. */
  private async settle(id: string, passing: ArchilSandboxState): Promise<ArchilSandbox> {
    const deadline = Date.now() + TRANSITION_TIMEOUT_MS

    for (;;) {
      const sandbox = await this.getSandbox(id)

      if (sandbox === null) {
        throw new ArchilApiError(404, 'not_found', `Archil sandbox ${id} disappeared`)
      }

      if (sandbox.status !== passing) {
        return sandbox
      }

      if (Date.now() >= deadline) {
        throw new Error(`Archil sandbox ${sandbox.name} is still ${passing} after three minutes`)
      }

      await this.delay()
    }
  }

  private delay(milliseconds = this.pollMs): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds))
  }

  /**
   * One call, retried as Archil's SDK retries: a region with no capacity is waited out for up to
   * ten seconds, and a read that met a passing failure, or no answer, is tried again. A call that
   * changes something and is not answered in `limitMs` fails: it may have been carried out.
   */
  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    body?: string,
    limitMs = this.limits.answerMs,
  ): Promise<T> {
    const started = Date.now()

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await within(limitMs, `${method} ${path}`, (signal) =>
          this.once(method, path, schema, body, signal),
        )
      } catch (cause) {
        const throttled =
          cause instanceof ArchilApiError && cause.code !== null && THROTTLED.has(cause.code)

        const passing =
          cause instanceof ArchilTimeoutError ||
          (cause instanceof ArchilApiError && TRANSIENT.has(cause.status))

        const retry =
          (throttled && Date.now() - started < THROTTLE_WAIT_MS) ||
          (method === 'GET' && passing && attempt < MAX_RETRIES)

        if (!retry) {
          throw cause
        }
      }

      await this.delay(Math.min(this.pollMs * 2 ** attempt, 2000))
    }
  }

  /** Sends one request and reads all of its answer. */
  private async once<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    body: string | undefined,
    signal: AbortSignal,
  ): Promise<T> {
    const headers = new Headers({
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: 'application/json',
    })

    const init: RequestInit = { method, headers, signal }

    if (body !== undefined) {
      headers.set('Content-Type', 'application/json')
      init.body = body
    }

    const response = await this.send(new Request(`${this.baseUrl}${path}`, init))

    if (!response.ok) {
      throw await this.failure(response)
    }

    return schema.parse(response.status === 204 ? null : await response.json())
  }

  private async failure(response: Response): Promise<ArchilApiError> {
    const text = await response.text()

    try {
      const parsed = errorBody.safeParse(JSON.parse(text))

      if (parsed.success) {
        return new ArchilApiError(response.status, parsed.data.code ?? null, parsed.data.error)
      }
    } catch {
      // Some answers, such as a missing key's 401, are plain text.
    }

    return new ArchilApiError(
      response.status,
      null,
      text.trim() === '' ? `Archil answered ${response.status}` : text.trim().slice(0, 300),
    )
  }
}
