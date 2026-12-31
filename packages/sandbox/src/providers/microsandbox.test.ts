import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { providerIdForSandbox } from '../names'
import { microsandboxProvider } from './microsandbox'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const writeBodySchema = z.object({ path: z.string(), contentBase64: z.string() })
const readBodySchema = z.object({ path: z.string() })

const execBodySchema = z.object({
  argv: z.array(z.string()),
  stdinBase64: z.string().optional(),
})

function decodeBase64(encoded: string): Uint8Array {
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

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary)
}

describe('microsandboxProvider', () => {
  test('selects microsandbox provider when SHUTTLE_WORKSPACE_MODE is microsandbox', () => {
    expect(providerIdForSandbox('repo-store', { SHUTTLE_WORKSPACE_MODE: 'microsandbox' })).toBe(
      'microsandbox',
    )
  })

  test('executes commands, reads/writes files, reports awake status, and destroys over HTTP', async () => {
    const files = new Map<string, Uint8Array>()
    const seenAuth: (string | null)[] = []
    let awake = true
    let destroyed = false

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        seenAuth.push(request.headers.get('authorization'))
        const url = new URL(request.url)

        if (request.method === 'GET' && url.pathname.endsWith('/status')) {
          return Response.json({ awake })
        }

        if (request.method === 'DELETE' && url.pathname === '/sandboxes/repo-store') {
          destroyed = true
          awake = false

          return Response.json({ destroyed: true })
        }

        if (request.method === 'POST' && url.pathname.endsWith('/mkdir')) {
          return new Response(null, { status: 204 })
        }

        if (request.method === 'POST' && url.pathname.endsWith('/write-bytes')) {
          const body = writeBodySchema.parse(await request.json())
          files.set(body.path, decodeBase64(body.contentBase64))

          return new Response(null, { status: 204 })
        }

        if (request.method === 'POST' && url.pathname.endsWith('/read-bytes')) {
          const body = readBodySchema.parse(await request.json())
          const held = files.get(body.path)

          if (held === undefined) {
            return new Response('not found', { status: 404 })
          }

          return new Response(new Blob([new Uint8Array(held)]))
        }

        if (request.method === 'POST' && url.pathname.endsWith('/exec')) {
          const body = execBodySchema.parse(await request.json())

          const stdinText =
            body.stdinBase64 === undefined ? '' : decoder.decode(decodeBase64(body.stdinBase64))

          const echoed = `${body.argv.join(' ')}|${stdinText}`

          return Response.json({
            exitCode: 0,
            stdoutBase64: encodeBase64(encoder.encode(echoed)),
            stderrBase64: '',
          })
        }

        return new Response('not found', { status: 404 })
      },
    })

    try {
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: microsandboxProvider does not touch DurableObjectState.
      const ctx = {} as unknown as DurableObjectState

      const machine = microsandboxProvider.open({
        ctx,
        env: {
          SHUTTLE_WORKSPACE_MODE: 'microsandbox',
          MICROSANDBOX_URL: `http://127.0.0.1:${server.port}`,
          MICROSANDBOX_TOKEN: 'dev-secret',
        },
        name: 'repo-store',
      })

      expect(machine.kind).toBe('container')
      expect(await machine.isAwake()).toBe(true)

      const host = await machine.host()
      await host.mkdir('/workspace/app')
      await host.writeFile('/workspace/app/hello.txt', 'hello microsandbox')
      expect(await host.readFile('/workspace/app/hello.txt')).toBe('hello microsandbox')

      const missingError = await host
        .readBytes('/workspace/missing')
        .then(() => '')
        .catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause)))

      expect(missingError).toContain('ENOENT')

      const chunks: string[] = []
      const stdin = new Blob([encoder.encode('from-stdin')]).stream()

      const proc = await host.exec(['echo', 'hi'], {
        stdin,
        onOutput: (chunk) => {
          chunks.push(`${chunk.stream}:${decoder.decode(chunk.data)}`)
        },
      })

      const out = await proc.output()
      expect(out.exitCode).toBe(0)
      expect(decoder.decode(out.stdout)).toBe('echo hi|from-stdin')
      expect(chunks).toEqual(['stdout:echo hi|from-stdin'])

      expect(await machine.destroy?.()).toBe(true)
      expect(destroyed).toBe(true)
      expect(await machine.isAwake()).toBe(false)
      expect(seenAuth.every((header) => header === 'Bearer dev-secret')).toBe(true)
    } finally {
      void server.stop(true)
    }
  })

  test('forwards per-sandbox image and resource headers when MICROSANDBOX_SANDBOXES matches', async () => {
    const seenHeaders: Record<string, string | null>[] = []

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        seenHeaders.push({
          image: request.headers.get('x-microsandbox-image'),
          vcpus: request.headers.get('x-microsandbox-vcpus'),
          memory: request.headers.get('x-microsandbox-memory-mib'),
          labels: request.headers.get('x-microsandbox-labels'),
        })

        return Response.json({ exitCode: 0, stdoutBase64: '', stderrBase64: '' })
      },
    })

    try {
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: microsandboxProvider does not touch DurableObjectState.
      const ctx = {} as unknown as DurableObjectState

      const policy = {
        sandboxFor: (name: string) =>
          name.startsWith('session:qa-')
            ? {
                image: 'shuttle-sandbox:browser',
                vcpuCount: 4,
                memoryMib: 6144,
                labels: { kind: 'qa' },
              }
            : null,
      }

      const qaMachine = microsandboxProvider.open({
        ctx,
        env: {
          SHUTTLE_WORKSPACE_MODE: 'microsandbox',
          MICROSANDBOX_URL: `http://127.0.0.1:${server.port}`,
          MICROSANDBOX_SANDBOXES: policy,
        },
        name: 'session:qa-1',
      })

      const regularMachine = microsandboxProvider.open({
        ctx,
        env: {
          SHUTTLE_WORKSPACE_MODE: 'microsandbox',
          MICROSANDBOX_URL: `http://127.0.0.1:${server.port}`,
          MICROSANDBOX_SANDBOXES: policy,
        },
        name: 'session:code-1',
      })

      await (await (await qaMachine.host()).exec(['true'])).output()
      await (await (await regularMachine.host()).exec(['true'])).output()

      expect(seenHeaders).toEqual([
        {
          image: 'shuttle-sandbox:browser',
          vcpus: '4',
          memory: '6144',
          labels: '{"kind":"qa"}',
        },
        {
          image: null,
          vcpus: null,
          memory: null,
          labels: null,
        },
      ])
    } finally {
      void server.stop(true)
    }
  })
})
