import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GitCommandEnv } from '../../git-auth'
import type { GitRunner } from '../git-runner'

/**
 * Bare repositories on this machine served over git's smart HTTP protocol (`git http-backend`
 * behind a local server), standing in for a host that fronts its git at its own domain. Every
 * request must carry `Authorization: Bearer <token>`; others are refused with 403. Each request's
 * path and whether it carried the token are kept in `requests`.
 */

/** A clean environment for git on this machine: no user or system config, never a prompt. */
export function quietGitEnv(home: string): GitCommandEnv {
  return {
    PATH: Bun.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  }
}

/** Runs a command and returns its output, throwing with what it said when it fails. */
export function runSync(argv: readonly string[], cwd: string, home: string): string {
  const result = Bun.spawnSync([...argv], { cwd, env: quietGitEnv(home) })

  if (result.exitCode !== 0) {
    throw new Error(`${argv.join(' ')}: ${result.stderr.toString()}`)
  }

  return result.stdout.toString().trim()
}

/** Where the header block of a CGI answer ends, and how long its separator is. */
function headerEnd(bytes: Uint8Array): { readonly at: number; readonly length: number } | null {
  for (let index = 0; index + 1 < bytes.length; index += 1) {
    if (bytes[index] === 10 && bytes[index + 1] === 10) {
      return { at: index, length: 2 }
    }

    if (
      bytes[index] === 13 &&
      bytes[index + 1] === 10 &&
      bytes[index + 2] === 13 &&
      bytes[index + 3] === 10
    ) {
      return { at: index, length: 4 }
    }
  }

  return null
}

export interface GitServer {
  /** The directory the repositories are in. */
  readonly root: string
  readonly token: string
  readonly requests: { readonly path: string; readonly authorized: boolean }[]
  /** A repository's URL. */
  url(name: string): string
  /** Makes a bare repository called `name` and returns its path. */
  create(name: string, options?: { readonly denyNonFastForwards?: boolean }): string
  stop(): void
}

export function serveGit(
  token = 'test-token',
  options: {
    /** Called on each authorized request before it is answered, while the client waits. */
    readonly onRequest?: (path: string) => void
  } = {},
): GitServer {
  const root = mkdtempSync(join(tmpdir(), 'shuttle-git-server-'))
  const requests: { path: string; authorized: boolean }[] = []
  const backend = join(root, '.home')

  mkdirSync(backend, { recursive: true })

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url)
      const authorized = request.headers.get('authorization') === `Bearer ${token}`

      requests.push({ path: `${url.pathname}${url.search}`, authorized })

      // Refused without a challenge, so git fails at once instead of asking for a password.
      if (!authorized) {
        return new Response('forbidden\n', { status: 403 })
      }

      options.onRequest?.(url.pathname)

      const body = new Uint8Array(await request.arrayBuffer())

      const cgi = Bun.spawn(['git', 'http-backend'], {
        env: {
          ...quietGitEnv(backend),
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: '1',
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: request.method,
          CONTENT_TYPE: request.headers.get('content-type') ?? '',
          CONTENT_LENGTH: String(body.byteLength),
          HTTP_CONTENT_ENCODING: request.headers.get('content-encoding') ?? '',
          GIT_PROTOCOL: request.headers.get('git-protocol') ?? '',
          REMOTE_USER: 'shuttle',
          REMOTE_ADDR: '127.0.0.1',
        },
        stdin: body,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      const output = new Uint8Array(await new Response(cgi.stdout).arrayBuffer())

      await cgi.exited

      const end = headerEnd(output)

      if (end === null) {
        return new Response(await new Response(cgi.stderr).text(), { status: 500 })
      }

      const headers = new Headers()
      let status = 200

      for (const line of new TextDecoder().decode(output.slice(0, end.at)).split(/\r?\n/)) {
        const colon = line.indexOf(':')

        if (colon <= 0) {
          continue
        }

        const name = line.slice(0, colon).trim()
        const value = line.slice(colon + 1).trim()

        if (name.toLowerCase() === 'status') {
          status = Number.parseInt(value, 10)
        } else {
          headers.append(name, value)
        }
      }

      return new Response(output.slice(end.at + end.length), { status, headers })
    },
  })

  return {
    root,
    token,
    requests,
    url: (name) => `http://127.0.0.1:${server.port}/${name}.git`,
    create(name, settings) {
      const path = join(root, `${name}.git`)

      runSync(['git', 'init', '--bare', '--quiet', '-b', 'main', path], root, backend)
      runSync(['git', 'config', 'uploadpack.allowAnySHA1InWant', 'true'], path, backend)
      runSync(['git', 'config', 'http.receivepack', 'true'], path, backend)

      if (settings?.denyNonFastForwards === true) {
        runSync(['git', 'config', 'receive.denyNonFastForwards', 'true'], path, backend)
      }

      return path
    },
    stop() {
      void server.stop(true)
      rmSync(root, { recursive: true, force: true })
    },
  }
}

/** A `GitRunner` that runs git as a process on this machine, keeping its caches under `root`. */
export function processGitRunner(root: string): GitRunner & { readonly calls: string[][] } {
  const calls: string[][] = []

  mkdirSync(root, { recursive: true })

  return {
    root,
    calls,
    async git(args, options) {
      calls.push([...args])

      const process = Bun.spawn(['git', ...args], {
        env: { ...quietGitEnv(root), ...options?.env },
        stdin: options?.stdin ?? 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      })

      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(process.stdout).arrayBuffer(),
        new Response(process.stderr).text(),
        process.exited,
      ])

      return { exitCode, stdout: new Uint8Array(stdout), stderr }
    },
  }
}
