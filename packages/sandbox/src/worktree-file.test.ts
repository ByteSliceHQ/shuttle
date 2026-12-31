import { afterEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { ContainerWorkspace } from './container-workspace'
import type { SandboxHost } from './host'
import { fakeEnv } from './testing/fake-env'
import { worktreeRoot } from './workspace'
import { readWorktreeFile, writeWorktreeFile } from './worktree-file'

const RUN = 'o-orgA-session_1'
const OTHER = 'o-orgA-session_2'
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A machine whose /workspace and /root are temporary directories, running commands for real. */
function machine() {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'shuttle-file-')))

  roots.push(top)

  // What a command prints is already a real path, so it is left as it is.
  const at = (text: string) =>
    text.replaceAll(/(?<![\w-])\/(workspace|root)(?=\/|'|$)/g, `${top}/$1`)

  const host: SandboxHost = {
    async exec(argv) {
      const command = argv[0] === 'timeout' ? ['bash', '-c', argv.at(-1) ?? ''] : argv
      const done = Bun.spawnSync(command.map(at))

      return {
        output: async () => ({
          stdout: new Uint8Array(done.stdout).buffer,
          stderr: new Uint8Array(done.stderr).buffer,
          exitCode: done.exitCode,
        }),
      }
    },
    readFile: async (path) => readFileSync(path.startsWith(top) ? path : at(path), 'utf8'),
    writeFile: async (path, content) =>
      writeFileSync(path.startsWith(top) ? path : at(path), content),
    readBytes: async () => new Uint8Array(),
    writeBytes: async () => {},
    mkdir: async (path) => {
      mkdirSync(path.startsWith(top) ? path : at(path), { recursive: true })
    },
  }

  const put = (path: string, text: string) => {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), text)
  }

  const link = (from: string, to: string) => {
    mkdirSync(dirname(at(from)), { recursive: true })
    symlinkSync(to.startsWith('/') ? at(to) : to, at(from))
  }

  const workspace = new ContainerWorkspace(async () => host, fakeEnv({}))

  return {
    put,
    link,
    text: (path: string) => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null),
    read: (path: string) => readWorktreeFile(workspace, 'container', RUN, path),
    write: (path: string, text: string) =>
      writeWorktreeFile(workspace, 'container', RUN, path, text),
  }
}

const root = worktreeRoot(RUN)

describe('a file of a session’s worktree', () => {
  test('is read, by its path in the worktree or its whole one', async () => {
    const box = machine()

    box.put(`${root}/demo/it's a file.ts`, 'one')

    const found = { status: 'found' as const, content: 'one' }

    expect(await box.read(`demo/it's a file.ts`)).toEqual(found)
    expect(await box.read(`${root}/demo/it's a file.ts`)).toEqual(found)
    expect(await box.read(`demo/src/../it's a file.ts`)).toEqual(found)
  })

  test('is missing when it is not there, and when there is no worktree', async () => {
    const box = machine()

    expect(await box.read('demo/none.ts')).toEqual({ status: 'missing' })

    box.put(`${root}/demo/a.ts`, 'one')

    expect(await box.read('demo/none.ts')).toEqual({ status: 'missing' })
    expect(await box.read('demo/new/none.ts')).toEqual({ status: 'missing' })
  })

  test('is outside when `..` leads out', async () => {
    const box = machine()

    box.put('/root/.claude/.credentials.json', 'secret')
    box.put(`${worktreeRoot(OTHER)}/demo/a.ts`, 'another session')
    box.put(`${root}/demo/a.ts`, 'one')

    for (const path of [
      '../../../root/.claude/.credentials.json',
      `${root}/../../../root/.claude/.credentials.json`,
      '/root/.claude/.credentials.json',
      `../${OTHER}/demo/a.ts`,
      '',
      '.',
      '..',
    ]) {
      expect(await box.read(path)).toEqual({ status: 'outside' })
      expect(await box.write(path, 'x')).toEqual({ status: 'outside' })
    }

    expect(box.text('/root/.claude/.credentials.json')).toBe('secret')
  })

  test('is outside when a link leads out, whether of the file or a directory above it', async () => {
    const box = machine()

    box.put('/root/.claude/.credentials.json', 'secret')
    box.put(`${root}/demo/a.ts`, 'one')
    box.link(`${root}/demo/file`, '/root/.claude/.credentials.json')
    box.link(`${root}/demo/home`, '/root')
    box.link(`${root}/demo/relative`, '../../../../root/.claude')
    box.link(`${root}/demo/chain`, 'home/.claude')
    box.link(`${root}/demo/dangling`, '/root/new.txt')

    for (const path of [
      'demo/file',
      'demo/home/.claude/.credentials.json',
      'demo/relative/.credentials.json',
      'demo/chain/.credentials.json',
      'demo/home/not-there',
      'demo/dangling',
    ]) {
      expect(await box.read(path)).toEqual({ status: 'outside' })
      expect(await box.write(path, 'x')).toEqual({ status: 'outside' })
    }

    expect(box.text('/root/.claude/.credentials.json')).toBe('secret')
    expect(box.text('/root/new.txt')).toBeNull()
  })

  test('is outside when the worktree itself was replaced by a link', async () => {
    const box = machine()

    box.put('/root/.claude/.credentials.json', 'secret')
    box.link(root, '/root')

    expect(await box.read('.claude/.credentials.json')).toEqual({ status: 'outside' })
  })

  test('is followed through a link that stays inside', async () => {
    const box = machine()

    box.put(`${root}/demo/docs/a.md`, 'one')
    box.link(`${root}/demo/current`, 'docs')

    expect(await box.read('demo/current/a.md')).toEqual({ status: 'found', content: 'one' })
    expect(await box.write('demo/current/b.md', 'two')).toEqual({ status: 'written' })
    expect(box.text(`${root}/demo/docs/b.md`)).toBe('two')
  })

  test('is written, with the directories it needs', async () => {
    const box = machine()

    box.put(`${root}/demo/a.ts`, 'one')

    expect(await box.write('demo/new/deep/b.ts', 'two')).toEqual({ status: 'written' })
    expect(box.text(`${root}/demo/new/deep/b.ts`)).toBe('two')
  })
})
