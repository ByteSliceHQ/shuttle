import { z } from 'zod'

import { ContainerWorkspace } from '../container-workspace'
import type { SandboxEnv } from '../env'
import type { HostExecOptions, HostOutput, HostProcess, SandboxHost } from '../host'
import { deliverWhole } from '../host-output'
import { microsandboxSpecHeaders } from '../microsandbox'
import { previewUnavailableResponse } from '../preview-proxy'
import { nonEmpty } from '../text'
import type { Workspace } from '../workspace'
import { containerModeRequired, type SandboxMachine, type SandboxProvider } from './types'

const execResponseSchema = z.object({
  pid: z.number().int().optional(),
  exitCode: z.number().int(),
  stdoutBase64: z.string(),
  stderrBase64: z.string(),
})

const statusResponseSchema = z.object({
  awake: z.boolean(),
})

const destroyResponseSchema = z.object({
  destroyed: z.boolean(),
})

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }

  return btoa(binary)
}

function fromBase64(encoded: string): Uint8Array {
  if (encoded === '') {
    return new Uint8Array(0)
  }

  const binary = atob(encoded)
  const out = new Uint8Array(binary.length)

  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }

  return out
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)

  new Uint8Array(copy).set(bytes)

  return copy
}

async function readStream(stream: ReadableStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function daemonBase(env: SandboxEnv): string {
  const url = nonEmpty(env.MICROSANDBOX_URL)

  if (url === undefined) {
    throw new Error('SHUTTLE_WORKSPACE_MODE is microsandbox, but MICROSANDBOX_URL is not set')
  }

  return url.replace(/\/+$/, '')
}

function authHeaders(env: SandboxEnv, extra: Record<string, string> = {}): Record<string, string> {
  const token = nonEmpty(env.MICROSANDBOX_TOKEN)

  return token === undefined ? extra : { ...extra, authorization: `Bearer ${token}` }
}

async function readErrorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '')

  return text === '' ? `HTTP ${response.status}` : text.slice(0, 500)
}

/**
 * A local Linux microsandbox reached through a host HTTP bridge (`MICROSANDBOX_URL`).
 * Used for local development so `workerd` Durable Objects can drive real `msb` micro-VMs.
 */
class MicrosandboxMachine implements SandboxMachine {
  readonly kind = 'container'

  private containerWs: ContainerWorkspace | null = null
  private cachedHost: SandboxHost | null = null

  constructor(
    private readonly env: SandboxEnv,
    private readonly name: string,
  ) {}

  private endpoint(suffix: string): string {
    return `${daemonBase(this.env)}/sandboxes/${encodeURIComponent(this.name)}${suffix}`
  }

  private requestHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const specHeaders = microsandboxSpecHeaders(
      this.env.MICROSANDBOX_SANDBOXES?.sandboxFor(this.name),
    )

    const merged = new Headers(extra)

    for (const [key, value] of [
      ['x-microsandbox-image', specHeaders['x-microsandbox-image']],
      ['x-microsandbox-vcpus', specHeaders['x-microsandbox-vcpus']],
      ['x-microsandbox-memory-mib', specHeaders['x-microsandbox-memory-mib']],
      ['x-microsandbox-labels', specHeaders['x-microsandbox-labels']],
    ] as const) {
      if (value !== undefined) {
        merged.set(key, value)
      }
    }

    const token = nonEmpty(this.env.MICROSANDBOX_TOKEN)

    if (token !== undefined) {
      merged.set('authorization', `Bearer ${token}`)
    }

    return Object.fromEntries(merged.entries())
  }

  async host(): Promise<SandboxHost> {
    if (this.cachedHost !== null) {
      return this.cachedHost
    }

    const endpoint = (suffix: string) => this.endpoint(suffix)
    const headers = (extra?: Record<string, string>) => this.requestHeaders(extra)

    const readBytes = async (path: string): Promise<Uint8Array> => {
      const response = await fetch(endpoint('/read-bytes'), {
        method: 'POST',
        headers: headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({ path }),
      })

      if (response.status === 404) {
        throw new Error(`ENOENT: no such file or directory, open '${path}'`)
      }

      if (!response.ok) {
        throw new Error(`microsandbox readBytes failed (${await readErrorMessage(response)})`)
      }

      return new Uint8Array(await response.arrayBuffer())
    }

    const writeBytes = async (path: string, content: Uint8Array): Promise<void> => {
      const response = await fetch(endpoint('/write-bytes'), {
        method: 'POST',
        headers: headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({ path, contentBase64: toBase64(content) }),
      })

      if (!response.ok) {
        throw new Error(`microsandbox writeBytes failed (${await readErrorMessage(response)})`)
      }
    }

    const created: SandboxHost = {
      exec: async (argv: string[], options?: HostExecOptions): Promise<HostProcess> => {
        const stdinBytes =
          options?.stdin === undefined ? undefined : await readStream(options.stdin)

        const run = (async (): Promise<HostOutput> => {
          const response = await fetch(endpoint('/exec'), {
            method: 'POST',
            headers: headers({ 'content-type': 'application/json' }),
            body: JSON.stringify({
              argv,
              cwd: options?.cwd,
              env: options?.env,
              stdinBase64: stdinBytes === undefined ? undefined : toBase64(stdinBytes),
            }),
          })

          if (!response.ok) {
            throw new Error(`microsandbox exec failed (${await readErrorMessage(response)})`)
          }

          const parsed = execResponseSchema.parse(await response.json())

          const whole: HostOutput = {
            stdout: toArrayBuffer(fromBase64(parsed.stdoutBase64)),
            stderr: toArrayBuffer(fromBase64(parsed.stderrBase64)),
            exitCode: parsed.exitCode,
          }

          deliverWhole(whole, options?.onOutput)

          return whole
        })()

        // Avoid unhandled rejection if the caller inspects output later.
        run.catch(() => {})

        return { output: () => run }
      },
      readBytes,
      readFile: async (path) => utf8Decoder.decode(await readBytes(path)),
      writeBytes,
      writeFile: (path, content) => writeBytes(path, utf8Encoder.encode(content)),
      mkdir: async (path) => {
        const response = await fetch(endpoint('/mkdir'), {
          method: 'POST',
          headers: headers({ 'content-type': 'application/json' }),
          body: JSON.stringify({ path }),
        })

        if (!response.ok) {
          throw new Error(`microsandbox mkdir failed (${await readErrorMessage(response)})`)
        }
      },
    }

    this.cachedHost = created

    return created
  }

  async workspace(): Promise<Workspace> {
    this.containerWs ??= new ContainerWorkspace(() => this.host(), this.env)

    return this.containerWs
  }

  async isAwake(): Promise<boolean> {
    try {
      const response = await fetch(this.endpoint('/status'), {
        headers: authHeaders(this.env),
      })

      if (!response.ok) {
        return false
      }

      return statusResponseSchema.parse(await response.json()).awake
    } catch {
      return false
    }
  }

  terminal(): Promise<Response> {
    return Promise.resolve(containerModeRequired())
  }

  async preview(request: Request, port: number): Promise<Response> {
    try {
      const url = new URL(request.url)
      const target = `${this.endpoint(`/preview/${port}`)}${url.pathname}${url.search}`
      const forwardHeaders = new Headers(request.headers)
      const token = nonEmpty(this.env.MICROSANDBOX_TOKEN)

      if (token !== undefined) {
        forwardHeaders.set('x-microsandbox-token', token)
      }

      return await fetch(target, {
        method: request.method,
        headers: forwardHeaders,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      })
    } catch {
      return previewUnavailableResponse(request, port)
    }
  }

  async destroy(): Promise<boolean> {
    this.containerWs = null
    this.cachedHost = null

    const response = await fetch(this.endpoint(''), {
      method: 'DELETE',
      headers: authHeaders(this.env),
    })

    if (!response.ok) {
      return false
    }

    return destroyResponseSchema.parse(await response.json()).destroyed
  }
}

export const microsandboxProvider: SandboxProvider = {
  id: 'microsandbox',
  location: 'local',
  open({ env, name }) {
    return new MicrosandboxMachine(env, name)
  },
}
