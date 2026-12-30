import { afterAll, describe, expect, mock, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { z } from 'zod'

import { scopedRunId } from '@shuttle/api'
import type { StoreAccess } from '@shuttle/git/store/port'
import { quietGitEnv, runSync, serveGit } from '@shuttle/git/store/testing/smart-http'
import type { SandboxEnv } from '@shuttle/sandbox/env'
import { userSandboxName } from '@shuttle/sandbox/names'
import type { SessionSandboxStub } from '@shuttle/sandbox/stub'
import { worktreeRepoPath } from '@shuttle/sandbox/workspace'

import { deleteMachine } from '../api/delete-machine'
import type { EngineEnv } from '../env'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { githubRepo } from '../testing/repos'
import { SANDBOX_BINDING_KEY } from './bind-sandbox'
import { LAST_SNAPSHOT_KEY, prepareSessionSandbox, saveSessionWork } from './handoff'
import { confirmWorkSaved } from './saved-work'
import { SPONSOR_STORAGE_KEY } from './sponsor'

/**
 * A session, its sandboxes and its git store for real: the sandbox object runs its own git on a
 * disk of its own, against a store served over HTTP. Only the machine is a stand-in, a directory
 * that deleting it removes.
 */

// The class `SessionSandbox` extends, and one its container library does. Only workerd has them.
class HostedClass {
  constructor(
    readonly ctx: DurableObjectState,
    readonly env: SandboxEnv,
  ) {}
}

void mock.module('cloudflare:workers', () => ({
  DurableObject: HostedClass,
  WorkerEntrypoint: HostedClass,
}))

const { SessionSandbox } = await import('@shuttle/sandbox/session-sandbox')

const ORG = 'orgA0000000000000000000000000000'
const TOKEN = 'store-token'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'shuttle-lost-machine-')))
const git = serveGit(TOKEN)

const execBody = z.object({
  argv: z.array(z.string()),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
})

const pathBody = z.object({ path: z.string() })

const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))

/** Where a run's session work goes in the store. */
const refs = (run: string) => `refs/shuttle/sessions/${run}/`

const unused = (): never => {
  throw new Error('a sandbox only asks its store for remotes')
}

/** Machines, each a directory named after its sandbox, behind the microsandbox daemon's HTTP API. */
const machines = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  idleTimeout: 60,
  async fetch(request) {
    const [, , name = '', action = ''] = new URL(request.url).pathname.split('/')
    const disk = diskOf(decodeURIComponent(name))
    const at = (text: string) => text.replaceAll('/workspace', join(disk, 'workspace'))

    if (request.method === 'DELETE') {
      rmSync(disk, { recursive: true, force: true })

      return Response.json({ destroyed: true })
    }

    mkdirSync(join(disk, 'workspace'), { recursive: true })

    if (action === 'mkdir') {
      mkdirSync(at(pathBody.parse(await request.json()).path), { recursive: true })

      return new Response(null, { status: 204 })
    }

    if (action !== 'exec') {
      return Response.json({ awake: true })
    }

    const body = execBody.parse(await request.json())
    // The workspace runs commands under `timeout`, which this machine may not have.
    const argv = body.argv[0] === 'timeout' ? body.argv.slice(4) : body.argv

    const process = Bun.spawn(argv.map(at), {
      cwd: at(body.cwd ?? '/workspace'),
      env: { ...quietGitEnv(disk), ...body.env },
      stdout: 'pipe',
      stderr: 'pipe',
    })

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(process.stdout).arrayBuffer(),
      new Response(process.stderr).arrayBuffer(),
      process.exited,
    ])

    return Response.json({ exitCode, stdoutBase64: base64(stdout), stderrBase64: base64(stderr) })
  },
})

function diskOf(sandboxName: string): string {
  return join(root, sandboxName.replaceAll(':', '-'))
}

afterAll(() => {
  void machines.stop(true)
  git.stop()
  rmSync(root, { recursive: true, force: true })
})

/** The message a promise rejects with, or null when it does not. */
const failureOf = <T>(attempt: Promise<T>): Promise<string | null> =>
  attempt.then(
    () => null,
    (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
  )

let count = 0

/** A session of a person's own, so nobody else's work is on their machine, on a repository of its own, ready to be given work. */
function session() {
  count += 1

  const owner = `alice${count}`
  const machine = userSandboxName(ORG, owner)
  const runId = scopedRunId(ORG, `session_lost_${count}`)
  const name = `glue${count}`
  const seed = join(root, `seed-${count}`)
  const bare = git.create(name)

  mkdirSync(seed)
  writeFileSync(join(seed, 'README.md'), 'base\n')

  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['add', '-A'],
    ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'],
    ['push', '-q', bare, 'main'],
  ]) {
    runSync(['git', ...args], seed, root)
  }

  const store: StoreAccess = {
    movesBranches: true,
    reader: unused,
    publish: unused,
    sessionRefs: (run: string) => ({ push: refs(run), read: refs(run) }),
    remote: async () => ({
      url: git.url(name),
      headers: { Authorization: `Bearer ${TOKEN}` },
      expiresAt: Number.POSITIVE_INFINITY,
      writableRefs: [],
    }),
  }

  const sandboxes = new Map<string, SessionSandboxStub>()

  const sandboxOf = (sandboxName: string): SessionSandboxStub => {
    const known = sandboxes.get(sandboxName)

    if (known !== undefined) {
      return known
    }

    const made: SessionSandboxStub = new SessionSandbox(
      // SAFETY: the object reads its name and keeps one number in its storage.
      { id: { name: sandboxName }, storage: memoryStorage() } as never,
      {
        SHUTTLE_WORKSPACE_MODE: 'microsandbox',
        MICROSANDBOX_URL: `http://127.0.0.1:${machines.port}`,
        STORE: store,
      },
    )

    sandboxes.set(sandboxName, made)

    return made
  }

  const repo = githubRepo('acme', name, {
    origin: { kind: 'store' },
    store: { repoName: name },
  })

  const binding = { sandboxName: 'folder:f1', repos: [repo] }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: a session's storage is read and written only by key here, which the memory storage answers.
  const storage = memoryStorage([
    [SANDBOX_BINDING_KEY, { ...binding, repos: [{ ...repo, origin: { ...repo.origin } }] }],
  ]) as unknown as DurableObjectStorage

  const env: EngineEnv = fakeEnv({
    SHUTTLE_WORKSPACE_MODE: 'archil',
    // SAFETY: sandboxes are reached only by name.
    SANDBOX: { getByName: sandboxOf } as never,
    // SAFETY: deleting a machine asks each session's run only for these two.
    LOOMS_RUN: {
      getByName: () => ({
        confirmWorkSaved: async (sandboxName: string, entries: readonly string[]) =>
          confirmWorkSaved(
            env,
            storage,
            runId,
            { sandboxName, entries },
            { activity: 'idle', tail: 1 },
          ),
        getStreamTail: async () => 1,
      }),
    } as never,
  })

  const file = (path: string, sandboxName = machine) =>
    join(diskOf(sandboxName), worktreeRepoPath(runId, name), path)

  return {
    env,
    storage,
    file,
    sandbox: () => sandboxOf(machine),
    /** What a message does first: the session's sandbox made ready. */
    message: async (from = owner) => {
      await storage.put(SPONSOR_STORAGE_KEY, from)
      await prepareSessionSandbox(env, storage, runId, binding)
    },
    /** What stopping does. */
    stop: () => saveSessionWork(env, storage, runId, [repo]),
    deleteMachine: () => deleteMachine(env, sandboxOf(machine), machine),
    /** The file as the store's copy of the session has it. */
    savedCopy: (path: string) =>
      runSync(['git', 'show', `${refs(runId)}w/${name}:${path}`], bare, root),
    runId,
    repo,
  }
}

describe('a session whose machine was deleted', () => {
  test('has its saved work back before it works again, and keeps it at the next stop', async () => {
    const { message, stop, deleteMachine: remove, file, savedCopy } = session()

    await message()
    writeFileSync(file('README.md'), 'edited\n')
    writeFileSync(file('new.md'), 'mine\n')
    await stop()

    expect(await remove()).toEqual({ deleted: true })
    expect(existsSync(file('README.md'))).toBe(false)

    await message()

    expect(readFileSync(file('README.md'), 'utf8')).toBe('edited\n')
    expect(readFileSync(file('new.md'), 'utf8')).toBe('mine\n')

    writeFileSync(file('later.md'), 'after\n')
    await stop()

    expect(savedCopy('README.md')).toBe('edited')
    expect(savedCopy('new.md')).toBe('mine')
    expect(savedCopy('later.md')).toBe('after')
  }, 30_000)

  test('carries its save when the next message is for someone else', async () => {
    const { message, stop, deleteMachine: remove, file } = session()

    await message()
    writeFileSync(file('new.md'), 'mine\n')
    await stop()
    expect(await remove()).toEqual({ deleted: true })
    await message('bob')

    expect(readFileSync(file('new.md', userSandboxName(ORG, 'bob')), 'utf8')).toBe('mine\n')
  }, 30_000)

  test('keeps its save when it stops again before anything was restored', async () => {
    const { message, stop, deleteMachine: remove, file, savedCopy, storage } = session()

    await message()
    writeFileSync(file('new.md'), 'mine\n')
    await stop()

    expect(await remove()).toEqual({ deleted: true })

    const saved = await storage.get(LAST_SNAPSHOT_KEY)

    expect(await stop()).toBeNull()
    expect(savedCopy('new.md')).toBe('mine')
    expect(await storage.get(LAST_SNAPSHOT_KEY)).toEqual(saved)
  }, 30_000)
})

describe('a save that was not restored', () => {
  test('is never replaced by a worktree started without it', async () => {
    const {
      message,
      stop,
      deleteMachine: remove,
      file,
      savedCopy,
      sandbox,
      runId,
      repo,
    } = session()

    await message()
    writeFileSync(file('new.md'), 'mine\n')
    await stop()
    expect(await remove()).toEqual({ deleted: true })

    // As a host that prepares the sandbox itself would, or a release that did not restore.
    await sandbox().ensureRepos(runId, [repo])
    await sandbox().ensureWorktree(runId, [repo])
    writeFileSync(file('README.md'), 'started again\n')

    expect(await failureOf(stop())).toContain('has not been restored')
    expect(savedCopy('new.md')).toBe('mine')

    // The next message brings the save back.
    await message()
    expect(readFileSync(file('new.md'), 'utf8')).toBe('mine\n')
  }, 30_000)

  test('is restored again when the first try stopped half way', async () => {
    const { message, stop, deleteMachine: remove, file, savedCopy, storage } = session()

    await message()
    writeFileSync(file('new.md'), 'mine\n')
    await stop()
    expect(await remove()).toEqual({ deleted: true })

    // A branch setting git refuses ends the restore after the worktree is made.
    const good = z
      .looseObject({ carried: z.array(z.looseObject({ snapshot: z.looseObject({}) })) })
      .parse(await storage.get(LAST_SNAPSHOT_KEY))

    await storage.put(LAST_SNAPSHOT_KEY, {
      ...good,
      carried: good.carried.map((each) => ({
        ...each,
        snapshot: { ...each.snapshot, config: [{ key: 'not a key', value: '1' }] },
      })),
    })

    expect(await failureOf(message())).toContain('Could not restore')
    expect(await failureOf(stop())).toContain('has not been restored')
    expect(savedCopy('new.md')).toBe('mine')

    await storage.put(LAST_SNAPSHOT_KEY, good)
    await message()
    writeFileSync(file('later.md'), 'after\n')
    await stop()

    expect(savedCopy('new.md')).toBe('mine')
    expect(savedCopy('later.md')).toBe('after')
  }, 30_000)
})
