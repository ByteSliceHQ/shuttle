import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer, get } from 'node:http'
import { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import { failureOf } from '../src/test-failure.ts'
import { carryIn, carryOut, decodeCarryIn, decodeCarryOut } from './carry.ts'

const made: string[] = []

afterAll(() => {
  for (const root of made) {
    rmSync(root, { recursive: true, force: true })
  }
})

function newRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'shuttle-carry-'))

  made.push(root)

  return root
}

/** A file under `root`, last changed at `day` (`2026-12-01`). */
function put(root: string, path: string, text: string, day: string, mode = 0o644): void {
  const full = join(root, path)

  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, text, { mode })
  utimesSync(full, new Date(day), new Date(day))
}

/** A link under `root` to `target`, made at `day`. */
function linkAt(root: string, path: string, target: string, day: string): void {
  const full = join(root, path)

  mkdirSync(dirname(full), { recursive: true })
  symlinkSync(target, full)
  lutimesSync(full, new Date(day), new Date(day))
}

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const server = createServer()

  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve))

  // SAFETY: a server listening on a TCP port has an address of this kind.
  const { port } = server.address() as AddressInfo

  await new Promise((resolve) => server.close(resolve))

  return port
}

const OUT = { paths: ['root', 'workspace'], leave: ['workspace/.shuttle/setup'] }

async function carry(from: string, to: string, theirs: readonly string[] = ['root/.codex']) {
  const port = await freePort()

  return Promise.all([
    carryOut(from, port, OUT, 5000),
    carryIn(to, { url: `http://127.0.0.1:${String(port)}/`, token: 't', theirs }, 5000),
  ])
}

/** Answers one request with `body`, and ends or cuts off the answer once its reader has it all. */
async function answering(body: Uint8Array, last: 'ended' | 'cut'): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(200)

    response.write(body, () => {
      // Long after `tar` has read the end of the archive, and has gone.
      setTimeout(() => (last === 'ended' ? response.end() : response.destroy()), 500)
    })

    server.close()
  })

  const port = await freePort()

  await new Promise<void>((resolve) => server.listen(port, resolve))

  return `http://127.0.0.1:${String(port)}/`
}

/** The archive of a machine with one file, `root/file`. */
function archive(): Uint8Array {
  const from = newRoot()

  put(from, 'root/file', 'theirs', '2026-12-20')

  return execFileSync('tar', ['-C', from, '-cf', '-', 'root'])
}

/** Each carry ends with a flush of the whole machine's disks, which is slow while others write. */
setDefaultTimeout(30_000)

describe('carrying files to a new machine', () => {
  test('every file arrives as it was, and both ends report the same', async () => {
    const [from, to] = [newRoot(), newRoot()]

    put(from, 'root/.codex/auth.json', 'signed in', '2026-12-13', 0o600)
    put(from, 'workspace/worktrees/run_1/app.ts', 'unsaved work', '2026-12-20')
    put(from, 'workspace/big', 'x'.repeat(5_000_000), '2026-12-20')
    symlinkSync('app.ts', join(from, 'workspace/worktrees/run_1/link'))

    const [sent, received] = await carry(from, to)

    expect(received).toEqual(sent)
    expect(sent.bytes).toBeGreaterThan(5_000_000)
    expect(readFileSync(join(to, 'root/.codex/auth.json'), 'utf8')).toBe('signed in')
    expect(statSync(join(to, 'root/.codex/auth.json')).mode & 0o777).toBe(0o600)
    expect(statSync(join(to, 'workspace/big')).size).toBe(5_000_000)
    expect(readFileSync(join(to, 'workspace/worktrees/run_1/app.ts'), 'utf8')).toBe('unsaved work')
    expect(readlinkSync(join(to, 'workspace/worktrees/run_1/link'))).toBe('app.ts')
  })

  test("the image's newer tools stay, and so do the person's edits and their sign-ins", async () => {
    const [from, to] = [newRoot(), newRoot()]

    // What the old image had, and what the person changed since.
    linkAt(from, 'root/bin/agent', 'agent-1', '2026-12-01')
    put(from, 'root/.bashrc', 'edited', '2026-12-15')
    put(from, 'root/.codex/config.toml', 'theirs', '2026-12-13')

    // What the new image has.
    linkAt(to, 'root/bin/agent', 'agent-2', '2026-12-21')
    put(to, 'root/.bashrc', 'stock', '2021-04-10')
    put(to, 'root/.codex/config.toml', 'stock', '2026-12-21')
    put(to, 'root/.codex/new-default', 'stock', '2026-12-21')

    await carry(from, to)

    expect(readlinkSync(join(to, 'root/bin/agent'))).toBe('agent-2')
    expect(readFileSync(join(to, 'root/.bashrc'), 'utf8')).toBe('edited')
    expect(readFileSync(join(to, 'root/.codex/config.toml'), 'utf8')).toBe('theirs')
    expect(readFileSync(join(to, 'root/.codex/new-default'), 'utf8')).toBe('stock')
  })

  test('directories both machines have are joined, as the person had them', async () => {
    const [from, to] = [newRoot(), newRoot()]

    put(from, 'root/.codex/sessions/2026/one', 'theirs', '2026-12-13')
    put(from, 'root/.local/share/notes', 'theirs', '2026-12-13')
    chmodSync(join(from, 'root/.codex'), 0o700)
    // Where one machine has a directory and the other a link, the newer of the two is kept whole.
    linkAt(from, 'root/tools', '/workspace/tools', '2026-12-15')
    linkAt(from, 'root/skills', '/workspace/skills', '2026-12-01')

    put(to, 'root/.codex/sessions/2026/one', 'stock', '2026-12-21')
    put(to, 'root/.codex/sessions/2026/two', 'stock', '2026-12-21')
    put(to, 'root/.local/bin/agent', 'stock', '2026-12-21')
    put(to, 'root/tools/a', 'stock', '2026-12-01')
    put(to, 'root/skills/a', 'stock', '2026-12-21')
    utimesSync(join(to, 'root/tools'), new Date('2026-12-01'), new Date('2026-12-01'))
    chmodSync(join(to, 'root/.codex'), 0o755)

    await carry(from, to)

    expect(readFileSync(join(to, 'root/.codex/sessions/2026/one'), 'utf8')).toBe('theirs')
    expect(readFileSync(join(to, 'root/.codex/sessions/2026/two'), 'utf8')).toBe('stock')
    expect(readFileSync(join(to, 'root/.local/share/notes'), 'utf8')).toBe('theirs')
    expect(readFileSync(join(to, 'root/.local/bin/agent'), 'utf8')).toBe('stock')
    expect(statSync(join(to, 'root/.codex')).mode & 0o777).toBe(0o700)
    expect(readlinkSync(join(to, 'root/tools'))).toBe('/workspace/tools')
    expect(readFileSync(join(to, 'root/skills/a'), 'utf8')).toBe('stock')
    // Nothing is left of where they were unpacked.
    expect(readdirSync(to)).toEqual(['root'])
  })

  test('the record of which setups have run stays behind', async () => {
    const [from, to] = [newRoot(), newRoot()]

    put(from, 'workspace/.shuttle/setup/run_1/app.json', '{}', '2026-12-20')
    put(from, 'workspace/.shuttle/agent/run_1/events.jsonl', '{}', '2026-12-20')

    await carry(from, to)

    expect(existsSync(join(to, 'workspace/.shuttle/setup'))).toBe(false)
    expect(existsSync(join(to, 'workspace/.shuttle/agent/run_1/events.jsonl'))).toBe(true)
  })

  test('a stream cut short fails on the end that was reading it', async () => {
    const to = newRoot()
    const port = await freePort()

    const server = createServer((_request, response) => {
      response.writeHead(200)
      response.write(new Uint8Array(4096), () => response.destroy())
    })

    await new Promise<void>((resolve) => server.listen(port, resolve))

    try {
      expect(
        await failureOf(
          carryIn(to, { url: `http://127.0.0.1:${String(port)}/`, token: 't', theirs: [] }, 1000),
        ),
      ).not.toBe('')

      expect(readdirSync(to)).toEqual([])
    } finally {
      server.close()
    }
  })

  test('a stream that ends after `tar` has read all it needs has arrived whole', async () => {
    const to = newRoot()
    const body = archive()
    const url = await answering(body, 'ended')

    const received = await carryIn(to, { url, token: 't', theirs: [] }, 1000)

    expect(received.bytes).toBe(body.byteLength)
    expect(readFileSync(join(to, 'root/file'), 'utf8')).toBe('theirs')
  })

  test('a stream cut short fails even when `tar` had read all it needs', async () => {
    const to = newRoot()
    const url = await answering(archive(), 'cut')

    expect(await failureOf(carryIn(to, { url, token: 't', theirs: [] }, 1000))).toContain('aborted')
    expect(readdirSync(to)).toEqual([])
  })

  test('an archive that cannot be unpacked fails with what `tar` said', async () => {
    const to = newRoot()
    const url = await answering(new TextEncoder().encode('not an archive'.repeat(1000)), 'ended')

    expect(await failureOf(carryIn(to, { url, token: 't', theirs: [] }, 1000))).toContain(
      'tar ended with',
    )

    expect(readdirSync(to)).toEqual([])
  })

  test('the old machine fails when the new one leaves while its `tar` is ending', async () => {
    const from = newRoot()
    const bin = newRoot()
    const path = process.env['PATH'] ?? ''

    put(from, 'root/file', 'x', '2026-12-20')

    // A `tar` that has said everything, and takes a while to exit.
    writeFileSync(
      join(bin, 'tar'),
      `#!/bin/sh\nPATH='${path}'\ntar "$@"\nexec >&- 2>&-\nsleep 1\n`,
      { mode: 0o755 },
    )

    process.env['PATH'] = `${bin}${delimiter}${path}`

    try {
      const port = await freePort()
      const sending = failureOf(carryOut(from, port, OUT, 5000))

      await new Promise<void>((resolve, reject) => {
        get(`http://127.0.0.1:${String(port)}/`, (response) => {
          response.once('data', () => {
            response.destroy()
            resolve()
          })
        }).on('error', reject)
      })

      expect(await sending).toContain('the new machine went away')
    } finally {
      process.env['PATH'] = path
    }
  })

  test('neither end waits for ever for the other', async () => {
    const from = newRoot()

    put(from, 'root/file', 'x', '2026-12-20')

    expect(await failureOf(carryOut(from, await freePort(), OUT, 50))).toContain('never asked')

    const url = `http://127.0.0.1:${String(await freePort())}/`

    expect(await failureOf(carryIn(newRoot(), { url, token: 't', theirs: [] }, 50))).toContain(
      'could not reach the old machine',
    )

    expect(await failureOf(carryOut(newRoot(), await freePort(), OUT, 50))).toContain(
      'nothing to carry',
    )
  })

  test('requests that are not whole are refused', () => {
    expect(() => decodeCarryOut({ paths: ['root'] })).toThrow('carry-out expects')
    expect(() => decodeCarryIn({ url: 'x', theirs: [] })).toThrow('carry-in expects')
    expect(decodeCarryOut({ paths: ['a'], leave: [] })).toEqual({ paths: ['a'], leave: [] })
  })
})
