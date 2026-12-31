import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  utimesSync,
} from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { join } from 'node:path'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { arrayField, isJsonObject, isString, stringField, type JsonValue } from './json.ts'

/**
 * Carries a person's files from the machine they have to the one that replaces it, when their
 * machine is made again from a newer image. The old machine serves them once, as a tar stream on a
 * port only a token opens, and the new machine fetches them from there. They go from one of the
 * person's machines to the other: the Worker starts both ends and is told only how many bytes
 * went across and their digest, so no sign-in ever passes through it.
 */

/** What one end of a carry saw go by. Both ends must have seen the same. */
export interface CarryReport {
  readonly bytes: number
  readonly sha256: string
}

/** What the old machine is asked to serve. Paths are relative to the root given with `--root`. */
export interface CarryOutRequest {
  readonly paths: readonly string[]
  /** Paths among them that stay behind. */
  readonly leave: readonly string[]
}

/** What the new machine is asked to fetch. */
export interface CarryInRequest {
  readonly url: string
  readonly token: string
  /**
   * Paths where the person's own file is kept whatever its age. Everywhere else a file both
   * machines have is kept from whichever has the newer one, so the image's newer tools stay and
   * so do the person's edits.
   */
  readonly theirs: readonly string[]
}

/** The header Archil reads a port's token from. */
const TOKEN_HEADER = 'X-Archil-Token'

/** How long the old machine waits to be asked, and the new one for it to answer. */
const MEET_MS = 30_000

/** How much of what `tar` printed is kept, to say why it failed. */
const KEPT_OUTPUT = 2000

function strings(value: JsonValue | undefined): string[] | undefined {
  return Array.isArray(value) && value.every(isString) ? value : undefined
}

export function decodeCarryOut(value: JsonValue | undefined): CarryOutRequest {
  if (isJsonObject(value)) {
    const paths = strings(arrayField(value, 'paths'))
    const leave = strings(arrayField(value, 'leave'))

    if (paths !== undefined && leave !== undefined) {
      return { paths, leave }
    }
  }

  throw new Error('carry-out expects JSON with paths and leave')
}

export function decodeCarryIn(value: JsonValue | undefined): CarryInRequest {
  if (isJsonObject(value)) {
    const url = stringField(value, 'url')
    const token = stringField(value, 'token')
    const theirs = strings(arrayField(value, 'theirs'))

    if (url !== undefined && token !== undefined && theirs !== undefined) {
      return { url, token, theirs }
    }
  }

  throw new Error('carry-in expects JSON with url, token and theirs')
}

/** Counts and hashes what goes through it. */
function meter() {
  const hash = createHash('sha256')
  let bytes = 0

  const stream = new Transform({
    transform(chunk: Uint8Array, _encoding, done) {
      hash.update(chunk)
      bytes += chunk.byteLength
      done(null, chunk)
    },
  })

  return { stream, report: (): CarryReport => ({ bytes, sha256: hash.digest('hex') }) }
}

/** Runs `tar`, keeping the end of what it prints. `ended` rejects unless it exits with 0. */
function tar(args: readonly string[]) {
  const child = spawn('tar', args, { stdio: ['pipe', 'pipe', 'pipe'] })
  let said = ''

  child.stderr.on('data', (chunk: Uint8Array) => {
    said = (said + new TextDecoder().decode(chunk)).slice(-KEPT_OUTPUT)
  })

  const ended = new Promise<void>((resolve, reject) => {
    child.on('error', reject)

    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`tar ended with ${String(code)}: ${said.trim()}`))
      }
    })
  })

  // Read later than it may fail; the caller still sees the failure when it awaits this.
  ended.catch(() => {})

  return { child, ended }
}

/**
 * Writes to what `child` reads, and takes and drops what comes after it has stopped reading. `tar`
 * stops at the end of the archive, which is before the end of the stream that carries it: were that
 * a failure here, a copy that arrived whole would be cut off just short of its end. Whether `tar`
 * stopped too early is for how it exited to say.
 */
function inputOf(child: ReturnType<typeof tar>['child']): Writable {
  child.stdin.on('error', () => {})

  return new Writable({
    write(chunk: Uint8Array, _encoding, done) {
      child.stdin.write(chunk, () => done())
    },
    final(done) {
      child.stdin.end()
      done()
    },
  })
}

/**
 * Serves the files to the first request on `port`, then stops listening. Rejects when nothing
 * asks for them in time, or they could not all be read and sent.
 */
export async function carryOut(
  root: string,
  port: number,
  request: CarryOutRequest,
  meetMs = MEET_MS,
): Promise<CarryReport> {
  const present = request.paths.filter((path) => existsSync(join(root, path)))

  if (present.length === 0) {
    throw new Error('there is nothing to carry')
  }

  const server = createServer()

  try {
    return await new Promise<CarryReport>((resolve, reject) => {
      const unasked = setTimeout(() => {
        reject(new Error('the new machine never asked for the files'))
      }, meetMs)

      server.on('error', reject)

      server.once('request', (_asked, response) => {
        clearTimeout(unasked)

        const leave = request.leave.map((path) => `--exclude=${path}`)
        const { child, ended } = tar(['-C', root, ...leave, '-cf', '-', '--', ...present])
        const { stream, report } = meter()

        // Listened for from the start: the new machine can go away while `tar` is still ending.
        const closed = new Promise<void>((sent, failed) => {
          response.on('close', () => {
            if (response.writableFinished) {
              sent()
            } else {
              failed(new Error('the new machine went away before it had the files'))
            }
          })
        })

        // Read later than it may fail; `send` still sees the failure when it awaits this.
        closed.catch(() => {})

        child.stdin.end()
        response.writeHead(200, { Connection: 'close' })

        const send = async () => {
          try {
            const served = pipeline(child.stdout, stream, response, { end: false })

            // `closed` only fails before the response is ended, and then nobody is left to serve.
            await Promise.race([closed, served.then(() => ended)])
          } catch (cause) {
            // Cut off rather than ended, so the other end cannot take a part for the whole.
            child.kill('SIGKILL')
            response.destroy()

            throw cause
          }

          response.end()
          await closed

          return report()
        }

        send().then(resolve, reject)
      })

      // Archil reaches a port only when it is listened to on every address.
      server.listen(port, '0.0.0.0')
    })
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

/**
 * Moves what is in the directory `from` into the directory `to`. Where both have a file, the newer
 * one is kept, or the one in `from` at and under the paths in `theirs`. Done here and not with
 * `tar --keep-newer-files`, which GNU tar 1.35 refuses for directories that exist.
 */
function moveInto(from: string, to: string, theirs: ReadonlySet<string>): void {
  for (const name of readdirSync(from)) {
    const source = join(from, name)
    const target = join(to, name)
    const arrived = lstatSync(source)
    const present = lstatSync(target, { throwIfNoEntry: false })

    if (present === undefined) {
      renameSync(source, target)
    } else if (arrived.isDirectory() && present.isDirectory()) {
      // Everything under a path of theirs is theirs too.
      const within = theirs.has(target)
        ? new Set(readdirSync(source).map((child) => join(target, child)))
        : theirs

      moveInto(source, target, within)

      if (arrived.uid !== present.uid || arrived.gid !== present.gid) {
        chownSync(target, arrived.uid, arrived.gid)
      }

      chmodSync(target, arrived.mode & 0o7777)
      utimesSync(target, arrived.atime, arrived.mtime)
    } else if (theirs.has(target) || arrived.mtimeMs > present.mtimeMs) {
      rmSync(target, { recursive: true, force: true })
      renameSync(source, target)
    }
  }
}

/** Asks for the files, again while the old machine is not listening yet. */
async function ask(request: CarryInRequest, meetMs: number): Promise<IncomingMessage> {
  const deadline = Date.now() + meetMs
  const get = request.url.startsWith('https:') ? httpsRequest : httpRequest

  for (;;) {
    let problem: string

    try {
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get(request.url, { headers: { [TOKEN_HEADER]: request.token } }, resolve)
          .on('error', reject)
          .end()
      })

      if (response.statusCode === 200) {
        return response
      }

      response.destroy()
      problem = `it answered ${String(response.statusCode)}`
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause)
    }

    if (Date.now() >= deadline) {
      throw new Error(`could not reach the old machine: ${problem}`)
    }

    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** Fetches the files into `root`, and returns once they are on the disk. */
export async function carryIn(
  root: string,
  request: CarryInRequest,
  meetMs = MEET_MS,
): Promise<CarryReport> {
  const response = await ask(request, meetMs)
  // Beside where the files go, so that moving them there copies nothing.
  const arrivals = mkdtempSync(join(root, '.shuttle-carry-'))
  const { stream, report } = meter()

  try {
    const { child, ended } = tar(['-C', arrivals, '-xpf', '-'])

    child.stdout.resume()

    try {
      // Both: the stream has to reach its end, and `tar` to have unpacked it.
      await Promise.all([pipeline(response, stream, inputOf(child)), ended])
    } catch (cause) {
      response.destroy()
      child.kill('SIGKILL')

      throw cause
    }

    moveInto(arrivals, root, new Set(request.theirs.map((path) => join(root, path))))
  } finally {
    rmSync(arrivals, { recursive: true, force: true })
  }

  // The old machine is deleted on the strength of this report.
  execFileSync('sync')

  return report()
}
