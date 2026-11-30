import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ContainerWorkspace } from './container-workspace'
import { environmentValues, setupMarkerPath, setupNote } from './environment'
import type { SandboxHost } from './host'
import { MemoryWorkspace } from './memory-workspace'
import { fakeEnv } from './testing/fake-env'
import { worktreeRepoPath } from './workspace'

const RUN = 'o-orgA-session_1'
const SECRET = 'setup_s3cr3t_value'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A sandbox whose /workspace is a temporary directory, running commands with their cwd and env. */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'shuttle-setup-'))
  roots.push(root)

  const at = (path: string) => path.replaceAll('/workspace', join(root, 'workspace'))
  const worktree = at(worktreeRepoPath(RUN, 'shop'))

  mkdirSync(worktree, { recursive: true })

  const host: SandboxHost = {
    async exec(argv, options) {
      // The workspace runs commands under `timeout`, which this machine may not have.
      const command = argv[0] === 'timeout' ? argv.slice(4) : argv

      const result = Bun.spawnSync(command, {
        cwd: options?.cwd === undefined ? root : at(options.cwd),
        env: { PATH: process.env.PATH ?? '', HOME: root, ...options?.env },
      })

      return {
        output: async () => ({
          stdout: new Uint8Array(result.stdout).buffer,
          stderr: new Uint8Array(result.stderr).buffer,
          exitCode: result.exitCode,
        }),
      }
    },
    readFile: async (path) => readFileSync(at(path), 'utf8'),
    writeFile: async (path, content) => writeFileSync(at(path), content),
    readBytes: async (path) => new Uint8Array(readFileSync(at(path))),
    writeBytes: async (path, content) => writeFileSync(at(path), content),
    mkdir: async (path) => {
      mkdirSync(at(path), { recursive: true })
    },
  }

  return { at, worktree, workspace: new ContainerWorkspace(async () => host, fakeEnv()) }
}

const SCRIPT = [
  'printf %s "$NPM_TOKEN" > token.txt',
  'echo run >> runs.txt',
  'echo "installed with $NPM_TOKEN"',
].join('; ')

describe('setup in a container workspace', () => {
  test('runs in the worktree with the values as its environment, once for the run', async () => {
    const box = sandbox()
    const request = { dir: 'shop', command: SCRIPT, env: { NPM_TOKEN: SECRET } }

    const first = await box.workspace.runSetup(RUN, request)
    const again = await box.workspace.runSetup(RUN, request)

    expect(first).toEqual({ status: 'ok', exitCode: 0, note: 'installed with ***' })
    expect(again).toEqual(first)
    expect(readFileSync(join(box.worktree, 'token.txt'), 'utf8')).toBe(SECRET)
    expect(readFileSync(join(box.worktree, 'runs.txt'), 'utf8')).toBe('run\n')

    // Recorded outside every worktree, without the value.
    const marker = box.at(setupMarkerPath(RUN, 'shop'))

    expect(existsSync(marker)).toBe(true)
    expect(readFileSync(marker, 'utf8')).not.toContain(SECRET)
  })

  test('a failing setup is reported with its exit code, and not run again', async () => {
    const box = sandbox()
    const request = { dir: 'shop', command: 'echo broken >&2; exit 3', env: {} }

    expect(await box.workspace.runSetup(RUN, request)).toEqual({
      status: 'failed',
      exitCode: 3,
      note: 'broken',
    })

    expect((await box.workspace.runSetup(RUN, request)).exitCode).toBe(3)
  })
})

describe('setup in a memory workspace', () => {
  test('is skipped: it runs no commands', async () => {
    expect(await new MemoryWorkspace().runSetup()).toEqual({
      status: 'skipped',
      exitCode: null,
      note: 'this sandbox runs no commands',
    })
  })
})

describe('environment values', () => {
  test('are only the names asked for that the port answers', async () => {
    const values = await environmentValues(
      { values: async () => ({ NPM_TOKEN: SECRET, OTHER: 'x' }) },
      RUN,
      { scope: null, setup: [], env: ['NPM_TOKEN', 'MISSING'] },
    )

    expect(values).toEqual({ NPM_TOKEN: SECRET })
  })

  test('are none without a port, or without names', async () => {
    const port = { values: async () => ({ NPM_TOKEN: SECRET }) }

    expect(
      await environmentValues(undefined, RUN, { scope: null, setup: [], env: ['NPM_TOKEN'] }),
    ).toEqual({})

    expect(await environmentValues(port, RUN, { scope: null, setup: [], env: [] })).toEqual({})
    expect(await environmentValues(port, RUN, undefined)).toEqual({})
  })

  test("a setup's note hides every value, the longest first", () => {
    expect(setupNote('first\nusing abc and abcdef\n\n', { A: 'abc', B: 'abcdef' })).toBe(
      'using *** and ***',
    )

    expect(setupNote('  \n', {})).toBeNull()
  })
})
