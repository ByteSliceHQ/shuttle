import { z } from 'zod'

import type { SandboxHttpResponse } from '../backend'

/** What every backend that drives a sandbox through a command line has in common. */

/** What `HTTP_SCRIPT` prints: the sandbox's answer. */
export const sandboxHttpResponseSchema: z.ZodType<SandboxHttpResponse> = z.object({
  status: z.number(),
  headers: z.array(z.tuple([z.string(), z.string()])),
  body: z.string(),
})

/** A process's stdin: the bytes given, or none. */
export function stdinOf(bytes: Uint8Array | undefined): Blob | 'ignore' {
  return bytes === undefined ? 'ignore' : new Blob([new Uint8Array(bytes)])
}

/** Reads one request as JSON on stdin, makes it against the sandbox's loopback, prints the answer. */
export const HTTP_SCRIPT = `
let text = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => (text += chunk))
process.stdin.on('end', async () => {
  const request = JSON.parse(text)
  const hasBody = request.body && request.method !== 'GET' && request.method !== 'HEAD'
  try {
    const response = await fetch('http://127.0.0.1:' + request.port + request.path, {
      method: request.method,
      headers: request.headers,
      redirect: 'manual',
      ...(hasBody ? { body: Buffer.from(request.body, 'base64') } : {}),
    })
    const body = Buffer.from(await response.arrayBuffer()).toString('base64')
    process.stdout.write(JSON.stringify({ status: response.status, headers: [...response.headers], body }))
  } catch (cause) {
    process.stderr.write(String(cause && cause.cause ? cause.cause.message || cause.cause : cause))
    process.exit(7)
  }
})
`

export async function collect(stream: ReadableStream<Uint8Array> | undefined): Promise<Uint8Array> {
  return stream ? new Uint8Array(await new Response(stream).arrayBuffer()) : new Uint8Array()
}

export function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}
