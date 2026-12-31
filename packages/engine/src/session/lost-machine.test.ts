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

import { scopedRunId, type MachineDeletion } from '@shuttle/api'
import type { StoreAccess } from '@shuttle/git/store/port'
import { quietGitEnv, runSync, serveGit } from '@shuttle/git/store/testing/smart-http'
import type { SandboxEnv } from '@shuttle/sandbox/env'
import { userSandboxName } from '@shuttle/sandbox/names'
import type { SessionSnapshot } from '@shuttle/sandbox/session-sync'
import type { SessionSandboxStub } from '@shuttle/sandbox/stub'
import { repoCheckoutPath, worktreeRepoPath } from '@shuttle/sandbox/workspace'

import { deleteMachine } from '../api/delete-machine'
import type { EngineEnv } from '../env'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { githubRepo } from '../testing/repos'
import { SANDBOX_BINDING_KEY } from './bind-sandbox'
import {
  LAST_SNAPSHOT_KEY,
  prepareSessionSandbox,
  saveSessionWork,
  type SavedSnapshot,
} from './handoff'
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

/** Where people are told what to do about a machine that was kept. */
const SANDBOX_DOCS = join(import.meta.dir, '../../../../docs/sandboxes.md')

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

/** Called when a machine is about to be deleted. */
let onDelete = () => {}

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
      onDelete()
      await Bun.sleep(20)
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
      // SAFETY: the object reads its name; the machine's provider keeps nothing in its storage.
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

  const storages = new Map<string, DurableObjectStorage>()

  const storageOf = (run: string): DurableObjectStorage => {
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: a session's storage is read and written only by key here, which the memory storage answers.
    const made = memoryStorage([
      [SANDBOX_BINDING_KEY, { ...binding, repos: [{ ...repo, origin: { ...repo.origin } }] }],
    ]) as unknown as DurableObjectStorage

    const known = storages.get(run) ?? made

    storages.set(run, known)

    return known
  }

  const env: EngineEnv = fakeEnv({
    SHUTTLE_WORKSPACE_MODE: 'archil',
    // SAFETY: sandboxes are reached only by name.
    SANDBOX: { getByName: sandboxOf } as never,
    // SAFETY: deleting a machine asks each session's run only for these two.
    LOOMS_RUN: {
      getByName: (run: string) => ({
        confirmWorkSaved: async (sandboxName: string, entries: readonly string[]) =>
          confirmWorkSaved(
            env,
            storageOf(run),
            run,
            { sandboxName, entries },
            { activity: 'idle', tail: 1 },
          ),
        getStreamTail: async () => 1,
      }),
    } as never,
  })

  /** The session `run`, on the person's machine unless someone else's message moves it. */
  const sessionOf = (run: string) => {
    const storage = storageOf(run)

    const file = (path: string, sandboxName = machine) =>
      join(diskOf(sandboxName), worktreeRepoPath(run, name), path)

    return {
      runId: run,
      storage,
      file,
      /** What a message does first: the session's sandbox made ready. */
      message: async (from = owner) => {
        await storage.put(SPONSOR_STORAGE_KEY, from)
        await prepareSessionSandbox(env, storage, run, binding)
      },
      /** What stopping does. */
      stop: () => saveSessionWork(env, storage, run, [repo]),
      /** What moving the session here again does, with work done since its last save. */
      restoreSaved: async () => {
        const saved = await storage.get<SavedSnapshot>(LAST_SNAPSHOT_KEY)

        for (const { snapshot } of saved?.carried ?? []) {
          await sandboxOf(userSandboxName(ORG, owner)).restoreSession(run, repo, snapshot)
        }
      },
      /** The file as the store's copy of the session has it. */
      savedCopy: (path: string) =>
        runSync(['git', 'show', `${refs(run)}w/${name}:${path}`], bare, root),
      /** Git in the session's worktree, as an agent runs it there. */
      git: (...args: string[]) => gitIn(join(file('README.md'), '..'), ...args),
      /** The same on someone else's machine. */
      gitOn: (who: string, ...args: string[]) =>
        gitIn(join(diskOf(userSandboxName(ORG, who)), worktreeRepoPath(run, name)), ...args),
    }
  }

  return {
    ...sessionOf(runId),
    env,
    repo,
    /** Another session of the same person's, on the same repository. */
    another: () => sessionOf(scopedRunId(ORG, `session_other_${name}`)),
    sandbox: () => sandboxOf(machine),
    deleteMachine: () => deleteMachine(env, sandboxOf(machine), machine),
    /** The provider loses the machine: nothing in Shuttle asked for it. */
    loseMachine: () => rmSync(diskOf(machine), { recursive: true, force: true }),
    /** The clone a person's sessions on this repository share. */
    clone: (who = owner) => join(diskOf(userSandboxName(ORG, who)), repoCheckoutPath(name)),
    /** The repository in the store. */
    bare,
  }
}

function gitIn(cwd: string, ...args: string[]): string {
  return runSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], cwd, root)
}

type Made = ReturnType<typeof session>

/** Commits `path` on whatever branch is checked out. */
function commit(
  { file, git: run }: Pick<ReturnType<typeof session>, 'file' | 'git'>,
  path: string,
) {
  writeFileSync(file(path), `${path}\n`)
  run('add', '-A')
  run('commit', '-q', '-m', path)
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

  test('is not restored over a worktree an older Shuttle saved, which leaves the mark of a fresh one', async () => {
    const { message, stop, file, savedCopy, clone, runId, repo } = session()
    const mark = `refs/shuttle/fresh/${runId}/${repo.dir}`

    await message()
    const start = gitIn(clone(), 'rev-parse', mark)

    writeFileSync(file('new.md'), 'mine\n')
    await stop()

    // What the older one leaves behind: its save, and none of the refs this one keeps.
    gitIn(clone(), 'update-ref', '-d', `refs/shuttle/saved/${runId}/${repo.dir}`)
    gitIn(clone(), 'update-ref', '-d', `refs/shuttle/snapshots/${runId}/${repo.dir}`)
    gitIn(clone(), 'update-ref', mark, start)
    writeFileSync(file('later.md'), 'after\n')

    await message()
    expect(readFileSync(file('later.md'), 'utf8')).toBe('after\n')

    await stop()
    expect(savedCopy('new.md')).toBe('mine')
    expect(savedCopy('later.md')).toBe('after')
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

describe("work outside the session's own branch", () => {
  test('a session left on a branch of its own comes back on it', async () => {
    const made = session()
    const { message, deleteMachine: remove, file, git: run } = made

    await message()
    run('checkout', '-q', '-b', 'feature')
    commit(made, 'work.md')
    writeFileSync(file('later.md'), 'not committed\n')

    const head = run('rev-parse', 'HEAD')

    expect(await remove()).toEqual({ deleted: true })
    await message()

    expect(run('symbolic-ref', '--short', 'HEAD')).toBe('feature')
    expect(run('rev-parse', 'HEAD')).toBe(head)
    expect(run('status', '--porcelain')).toBe('?? later.md')
    expect(readFileSync(file('later.md'), 'utf8')).toBe('not committed\n')
  }, 30_000)

  test('its own branches come back, and one renamed under another does not stop its saves', async () => {
    const made = session()
    const { message, stop, deleteMachine: remove, git: run, runId } = made

    await message()

    const own = run('symbolic-ref', '--short', 'HEAD')

    run('checkout', '-q', '-b', `shuttle/${runId}/a`)
    commit(made, 'a.md')
    run('checkout', '-q', own)
    await stop()
    run('branch', '-m', `shuttle/${runId}/a`, `shuttle/${runId}/a/b`)
    await stop()

    const branches = () => run('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')
    const before = branches()

    expect(before).toContain('/a/b ')
    expect(await remove()).toEqual({ deleted: true })
    await message()
    expect(branches()).toBe(before)
  }, 30_000)

  test('a branch renamed elsewhere is restored over what it was called here', async () => {
    const made = session()
    const { message, git: run, runId, clone } = made

    await message()
    run('checkout', '-q', '-b', `shuttle/${runId}/a`)
    commit(made, 'a.md')
    await message('bob')

    const bob = join(made.file('README.md', userSandboxName(ORG, 'bob')), '..')

    gitIn(bob, 'branch', '-m', `shuttle/${runId}/a`, `shuttle/${runId}/a/b`)
    // Made on the first machine since the session left it.
    commit(made, 'since.md')

    const since = run('rev-parse', 'HEAD')

    await message()

    expect(run('symbolic-ref', '--short', 'HEAD')).toBe(`shuttle/${runId}/a/b`)
    expect(gitIn(clone(), 'branch', '--contains', since)).toContain(`shuttle/${runId}-saved/`)

    // What was put aside is in no save, so the machine is kept for it, its branch deleted or not.
    const answers = [await made.deleteMachine()]

    for (const name of run('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')) {
      if (name.includes('-saved/')) {
        run('branch', '-q', '-D', name)
      }
    }

    answers.push(await made.deleteMachine())
    expect(answers.map(({ deleted }) => deleted)).toEqual([false, false])
  }, 30_000)

  test('a save that was pushed and never recorded is restored, branches and all', async () => {
    const made = session()
    const { message, stop, git: run, storage, runId, loseMachine } = made

    await message()
    run('checkout', '-q', '-b', `shuttle/${runId}/a`)
    commit(made, 'a.md')
    await stop()

    const recorded = await storage.get(LAST_SNAPSHOT_KEY)

    run('branch', '-m', `shuttle/${runId}/a`, `shuttle/${runId}/a/b`)
    run('branch', `shuttle/${runId}/c`)
    commit(made, 'b.md')
    await stop()

    const branches = () => run('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')
    const before = branches()

    await storage.put(LAST_SNAPSHOT_KEY, recorded)
    loseMachine()
    await message()

    const back = new Set(branches().split('\n'))

    expect(before.split('\n').filter((branch) => !back.has(branch))).toEqual([])
    expect(existsSync(made.file('b.md'))).toBe(true)
  }, 30_000)
})

describe('a session moved to another person', () => {
  test('takes its own work and nothing another session left in the clone', async () => {
    const shared = session()
    const secret = shared.another()

    await shared.message()
    await secret.message()
    secret.git('checkout', '-q', '-b', 'secret-plan')
    commit(secret, 'secret.md')
    writeFileSync(secret.file('draft.md'), 'secret draft\n')

    const hidden = secret.git('rev-parse', 'HEAD')

    shared.git('checkout', '-q', '-b', 'feature')
    commit(shared, 'shared.md')
    await secret.stop()
    await shared.message('bob')

    const clone = shared.clone('bob')

    expect(gitIn(clone, 'for-each-ref')).not.toContain('secret-plan')
    expect(gitIn(clone, 'cat-file', '--batch-all-objects', '--batch-check')).not.toContain(hidden)
    expect(gitIn(clone, 'rev-parse', 'feature')).toBe(shared.git('rev-parse', 'feature'))

    // Nor does anything the shared session keeps in the store lead to it.
    const stored = gitIn(shared.bare, 'for-each-ref', '--format=%(refname)', refs(shared.runId))

    expect(gitIn(shared.bare, 'rev-list', ...stored.split('\n'))).not.toContain(hidden)
  }, 30_000)
})

describe('a save, whatever the repository is set to', () => {
  test('pushes to the session and nowhere else, and runs no hook', async () => {
    const made = session()
    const { message, stop, git: run, file, clone, bare } = made
    const inner = git.create(`inner${count}`)
    const seed = join(root, `inner-seed-${count}`)

    mkdirSync(seed)
    gitIn(seed, 'init', '-q', '-b', 'main')
    gitIn(seed, 'commit', '-q', '--allow-empty', '-m', 'inner')
    gitIn(seed, 'push', '-q', inner, 'main')

    await message()
    run('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', inner, 'inner')
    gitIn(file('inner'), 'commit', '-q', '--allow-empty', '-m', 'not for the submodule’s remote')
    commit(made, 'work.md')
    run('tag', '-a', 'v1', '-m', 'one')

    for (const [key, value] of [
      ['submodule.recurse', 'true'],
      ['push.recurseSubmodules', 'on-demand'],
      ['push.followTags', 'true'],
      ['push.gpgSign', 'true'],
      ['push.pushOption', 'ci.skip'],
    ] as const) {
      run('config', key, value)
    }

    mkdirSync(join(clone(), '.git/hooks'), { recursive: true })
    writeFileSync(join(clone(), '.git/hooks/pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })

    expect(await stop()).not.toBeNull()
    expect(gitIn(inner, 'log', '--format=%s', 'main')).toBe('inner')

    const elsewhere = gitIn(bare, 'for-each-ref', '--format=%(refname)')
      .split('\n')
      .filter((ref) => !ref.startsWith(refs(made.runId)))

    expect(elsewhere).toEqual(['refs/heads/main'])
  }, 30_000)
})

/** Why the machine was kept, once `prepare` left something in the session's work on it. */
async function kept(
  prepare: (made: ReturnType<typeof session>) => void,
): Promise<string | undefined> {
  const made = session()

  await made.message()
  prepare(made)

  const answer = await made.deleteMachine()

  expect(answer.deleted).toBe(false)
  expect(existsSync(made.file('README.md'))).toBe(true)

  return !answer.deleted && answer.kept.reason === 'unsaved'
    ? [...answer.kept.sessions, ...answer.kept.repositories].map(({ why }) => why).join(' ')
    : undefined
}

/** Why it was kept, once `prepare` left something in a worktree in a folder git ignores. */
const keptFor = (prepare: (inner: string) => void) =>
  kept(({ file, git: run }) => {
    writeFileSync(file('.gitignore'), '.claude/\n')
    run('worktree', 'add', '-q', '--detach', '.claude/worktrees/secret-plan')
    prepare(file('.claude/worktrees/secret-plan'))
  })

/** The commits of the one repository a machine was kept for. */
function commitsNamed(answer: MachineDeletion): readonly string[] {
  return answer.deleted || answer.kept.reason !== 'unsaved'
    ? []
    : answer.kept.repositories.flatMap(({ commits }) => commits)
}

/** Runs what the docs say to do with them, in the session's worktree. */
function keepAsDocumented(made: Made, commits: readonly string[]) {
  const [, script = 'exit 1'] =
    /```sh\n(\s*own=[\s\S]*?)```/.exec(readFileSync(SANDBOX_DOCS, 'utf8')) ?? []

  const steps = script.replace(/(for commit in )[^;]*/, `$1${commits.join(' ')}`)

  runSync(['bash', '-ec', steps], join(made.file('README.md'), '..'), root)
}

const branchOf = (made: Made) => made.git('symbolic-ref', '--short', 'HEAD')

describe('a machine with something no save holds', () => {
  test('is kept for a stash', async () => {
    const why = await kept(({ file, git: run }) => {
      writeFileSync(file('README.md'), 'stashed\n')
      run('stash')
    })

    expect(why).toBe('It has a stash that no save holds.')
  }, 30_000)

  test('is kept for commits its session does not save, without naming where they are', async () => {
    const left = {
      'on another branch': (made: Made) => {
        const back = branchOf(made)
        made.git('checkout', '-q', '-b', 'secret-plan')
        commit(made, 'work.md')
        made.git('checkout', '-q', back)
      },
      'on a branch since deleted': (made: Made) => {
        const back = branchOf(made)
        made.git('checkout', '-q', '-b', 'secret-plan')
        commit(made, 'work.md')
        made.git('checkout', '-q', back)
        made.git('branch', '-q', '-D', 'secret-plan')
      },
      'on no branch, and left': (made: Made) => {
        const back = branchOf(made)
        made.git('checkout', '-q', '--detach')
        commit(made, 'work.md')
        made.git('checkout', '-q', back)
      },
      'on a branch named like the remote’s': (made: Made) => {
        const back = branchOf(made)
        made.git('checkout', '-q', '-b', 'origin/main')
        commit(made, 'work.md')
        made.git('checkout', '-q', back)
      },
      'on a branch made before an amend': (made: Made) => {
        commit(made, 'work.md')
        made.git('branch', 'backup')
        made.git('commit', '-q', '--amend', '-m', 'better')
      },
      'on a branch made before a rebase': (made: Made) => {
        commit(made, 'work.md')
        made.git('branch', 'backup')
        // By someone else, or a rebase in the same second makes the very same commit.
        made.git('-c', 'user.name=other', 'rebase', '-q', '--force-rebase', 'main')
      },
      'on a branch whose rebase was aborted': (made: Made) => {
        const back = branchOf(made)
        made.git('checkout', '-q', '-b', 'feature')
        commit(made, 'work.md')
        made.git('-c', "sequence.editor=perl -pi -e 's/^pick/edit/'", 'rebase', '-q', '-i', 'main')
        made.git('rebase', '--abort')
        made.git('checkout', '-q', back)
      },
      'reset away': (made: Made) => {
        commit(made, 'work.md')
        made.git('reset', '-q', '--hard', 'HEAD~1')
      },
    } satisfies Record<string, (made: Made) => void>

    const answers = await Promise.all(
      Object.entries(left).map(async ([where, prepare]) => `${where}: ${await kept(prepare)}`),
    )

    const unreached = ['on a branch since deleted', 'on no branch, and left', 'reset away']

    expect(answers).toEqual(
      Object.keys(left).map((where) =>
        unreached.includes(where)
          ? `${where}: It has commits left behind by a reset or a deleted branch that no save holds.`
          : `${where}: It has commits that no save holds.`,
      ),
    )
  }, 60_000)

  test('is kept while its session is on no branch', async () => {
    expect(await kept(({ git: run }) => run('checkout', '-q', '--detach'))).toContain('no branch')
  }, 30_000)

  test('is kept for a tag on a commit made here', async () => {
    const why = await kept((made) => {
      commit(made, 'work.md')
      made.git('tag', 'secret-tag')
    })

    expect(why).toBe('It has tags that no save holds.')
  }, 30_000)

  test('names the commits, and may go once they are on branches of a session, as the docs say', async () => {
    const ways = {
      'reset away': (made: Made) => {
        commit(made, 'one.md')
        commit(made, 'two.md')
        made.git('reset', '-q', '--hard', 'HEAD~2')
      },
      'put aside by a restore': async (made: Made) => {
        commit(made, 'one.md')
        await made.stop()
        commit(made, 'two.md')
        await made.restoreSaved()
      },
      'reset away with another branch checked out': (made: Made) => {
        made.git('checkout', '-q', '-b', 'feature')
        commit(made, 'one.md')
        made.git('reset', '-q', '--hard', 'HEAD~1')
      },
      'on another branch, and one since deleted': (made: Made) => {
        const back = branchOf(made)

        for (const name of ['plan', 'other']) {
          made.git('checkout', '-q', '-b', name)
          commit(made, `${name}.md`)
        }

        made.git('checkout', '-q', back)
        made.git('branch', '-q', '-D', 'other')
      },
    } satisfies Record<string, (made: Made) => void | Promise<void>>

    const named = await Promise.all(
      Object.values(ways).map(async (leave) => {
        const made = session()

        await made.message()
        await leave(made)

        const commits = commitsNamed(await made.deleteMachine())

        keepAsDocumented(made, commits)
        expect(await made.deleteMachine()).toEqual({ deleted: true })

        // The work is in the save, and back with the session.
        await made.message()

        for (const each of commits) {
          expect(made.git('branch', '--contains', each)).toContain('-kept-')
        }

        return commits.length
      }),
    )

    // One for each line of work, not one for each commit.
    expect(named).toEqual([1, 1, 1, 1])
  }, 60_000)

  test('names a stash too, which has to be dropped once it is kept', async () => {
    const made = session()

    await made.message()
    writeFileSync(made.file('README.md'), 'stashed\n')
    made.git('stash')

    const stash = made.git('rev-parse', 'refs/stash')
    const commits = commitsNamed(await made.deleteMachine())

    expect(commits).toEqual([stash])
    keepAsDocumented(made, commits)
    made.git('stash', 'drop', '-q')
    expect(await made.deleteMachine()).toEqual({ deleted: true })
  }, 30_000)

  test('what the docs say to do brings nothing over from another session', async () => {
    const made = session()
    const other = made.another()

    await made.message()
    await other.message()

    // The other's: saved, amended since, and thrown away once saved.
    commit(other, 'saved.md')

    const first = other.git('rev-parse', 'HEAD')

    await other.stop()
    other.git('commit', '-q', '--amend', '-m', 'amended')

    const amended = other.git('rev-parse', 'HEAD')

    commit(made, 'mine.md')

    const mine = made.git('rev-parse', 'HEAD')

    made.git('reset', '-q', '--hard', 'HEAD~1')

    const commits = commitsNamed(await made.deleteMachine())

    expect(commits).toEqual([mine])
    keepAsDocumented(made, commits)
    await made.stop()

    const held = runSync(['git', 'rev-list', `--glob=${refs(made.runId)}*`], made.bare, root).split(
      '\n',
    )

    expect(held).toContain(mine)
    expect(held).not.toContain(first)
    expect(held).not.toContain(amended)
  }, 30_000)

  test('is kept for a tag on a file, which is on no commit', async () => {
    const why = await kept(({ file, git: run }) => {
      writeFileSync(file('note.md'), 'only here\n')
      run('tag', 'note', run('hash-object', '-w', 'note.md'))
      rmSync(file('note.md'))
    })

    expect(why).toBe('It has tags that no save holds.')
  }, 30_000)

  test('is kept for a commit made after its session moved away', async () => {
    const made = session()

    await made.message()
    await made.message('bob')
    made.git('commit', '-q', '--allow-empty', '-m', 'since')

    expect(await made.deleteMachine()).toMatchObject({
      kept: { repositories: [{ why: 'It has commits that no save holds.' }] },
    })
  }, 30_000)

  test('is kept for a branch on what its session amended after it moved away', async () => {
    const made = session()

    await made.message()
    commit(made, 'work.md')
    made.git('branch', 'backup')

    await made.message('bob')
    made.gitOn('bob', 'commit', '-q', '--amend', '-m', 'better')
    await made.stop()

    expect(await made.deleteMachine()).toMatchObject({
      kept: { sessions: [], repositories: [{ why: 'It has commits that no save holds.' }] },
    })

    // Its own branch is an old copy, and does not keep the machine.
    made.git('branch', '-q', '-D', 'backup')
    expect(await made.deleteMachine()).toEqual({ deleted: true })
  }, 30_000)

  test('is kept for changes made after its session moved away', async () => {
    const made = session()

    await made.message()
    await made.message('bob')
    writeFileSync(made.file('since.md'), 'since\n')

    expect(await made.deleteMachine()).toMatchObject({
      kept: { sessions: [{ sessionId: made.runId }] },
    })
  }, 30_000)

  test('is kept for commits of a session whose worktree was removed', async () => {
    const answers = await Promise.all(
      [true, false].map(async (folderStays) => {
        const { another, clone, deleteMachine: remove } = session()
        const gone = another()
        const worktree = join(gone.file('README.md'), '..')

        await gone.message()
        commit(gone, 'work.md')
        gitIn(clone(), 'worktree', 'remove', '--force', worktree)
        rmSync(join(worktree, '..'), { recursive: true, force: true })

        if (folderStays) {
          mkdirSync(join(worktree, '..'))
        }

        return remove()
      }),
    )

    const refused = {
      deleted: false,
      kept: {
        reason: 'unsaved',
        sessions: [],
        repositories: [{ why: 'It has commits that no save holds.' }],
      },
    }

    expect(answers).toMatchObject([refused, refused])
  }, 30_000)

  test('is kept for a worktree in a folder its repository ignores', async () => {
    const [changed, committed] = await Promise.all([
      keptFor((inner) => writeFileSync(join(inner, 'README.md'), 'changed\n')),
      keptFor((inner) => gitIn(inner, 'commit', '-q', '--allow-empty', '-m', 'there')),
    ])

    expect(changed).toBe('It has changes in another worktree that no save holds.')
    expect(committed).toBe('It has commits that no save holds.')
  }, 30_000)

  test('is deleted when what is left is a commit that was amended or rebased', async () => {
    const made = session()
    const { message, deleteMachine: remove, git: run } = made

    await message()
    commit(made, 'one.md')
    run('commit', '-q', '--amend', '-m', 'better')
    commit(made, 'two.md')
    run('rebase', '-q', '--force-rebase', 'main')

    expect(await remove()).toEqual({ deleted: true })
  }, 30_000)

  test('is deleted when each session is on a branch of its own', async () => {
    const made = session()
    const other = made.another()

    for (const [each, name] of [
      [made, 'one'],
      [other, 'two'],
    ] as const) {
      await each.message()
      each.git('checkout', '-q', '-b', name)
      commit(each, `${name}.md`)
      each.git('branch', `under-${name}`)
      commit(each, `${name}-more.md`)
    }

    expect(await made.deleteMachine()).toEqual({ deleted: true })
  }, 30_000)

  test('is kept for a repository inside the repository', async () => {
    const why = await kept((made) => {
      const inner = made.file('inner')

      mkdirSync(inner)
      runSync(['git', 'init', '-q', '-b', 'main'], inner, root)
      writeFileSync(join(inner, 'a.md'), 'a\n')
      runSync(['git', 'add', '-A'], inner, root)

      runSync(
        ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a'],
        inner,
        root,
      )
    })

    expect(why).toContain('a repository inside it')
  }, 30_000)

  test('is kept for a repository made where its worktree was', async () => {
    const why = await kept((made) => {
      const worktree = join(made.file('README.md'), '..')

      rmSync(worktree, { recursive: true })
      runSync(['git', 'clone', '-q', made.clone(), worktree], root, root)
      made.git('checkout', '-q', '-b', 'feature')
      commit(made, 'feature.md')
      made.git('checkout', '-q', '-')
    })

    expect(why).toContain("a repository of its own where the session's was")
  }, 30_000)

  test('is kept for a commit only the reflog of a submodule leads to, and not for one amended there', async () => {
    const made = session()

    await made.message()

    const remote = join(root, `inner-${made.runId}.git`)

    runSync(['git', 'clone', '-q', '--bare', made.bare, remote], root, root)
    made.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', remote, 'inner')
    made.git('commit', '-q', '-m', 'inner')

    const inner = (...args: string[]) =>
      runSync(
        ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
        made.file('inner'),
        root,
      )

    inner('commit', '-q', '--allow-empty', '-m', 'only here')

    const only = inner('rev-parse', 'HEAD')

    inner('reset', '-q', '--hard', 'HEAD~1')

    expect(await made.deleteMachine()).toMatchObject({
      kept: { sessions: [{ why: 'Shuttle does not save a repository inside it.' }] },
    })

    // Pushed as something else: what an amend replaced is let go, as in the repository itself.
    inner('reset', '-q', '--hard', only)
    inner('commit', '-q', '--amend', '--allow-empty', '-m', 'said better')
    inner('push', '-q', 'origin', 'HEAD')
    made.git('commit', '-q', '-am', 'inner')
    expect(await made.deleteMachine()).toEqual({ deleted: true })
  }, 30_000)

  test('is kept for a merge that is not finished', async () => {
    const why = await kept((made) => {
      const own = made.git('symbolic-ref', '--short', 'HEAD')

      made.git('checkout', '-q', '-b', 'side')
      commit(made, 'side.md')
      made.git('checkout', '-q', own)
      commit(made, 'own.md')
      made.git('merge', '--no-commit', '--no-ff', 'side')
    })

    expect(why).toContain('merge')
  }, 30_000)

  test('is kept for changes in another worktree', async () => {
    const why = await kept(({ file, git: run }) => {
      const other = join(file('README.md').split('/workspace/')[0] ?? '', 'elsewhere')

      run('worktree', 'add', '-q', '-b', 'elsewhere', other)
      writeFileSync(join(other, 'README.md'), 'changed there\n')
    })

    expect(why).toBe('It has changes in another worktree that no save holds.')
  }, 30_000)

  test('is deleted when only files git ignores would go', async () => {
    const { message, deleteMachine: remove, file } = session()

    await message()
    writeFileSync(file('.gitignore'), '.env\n')
    writeFileSync(file('.env'), 'KEY=1\n')

    expect(await remove()).toEqual({ deleted: true })
  }, 30_000)
})

describe('a machine its provider lost', () => {
  test('is restored once, so work done since is not written over', async () => {
    const { message, stop, loseMachine, file, sandbox, storage, runId, repo } = session()

    await message()
    writeFileSync(file('new.md'), 'mine\n')
    await stop()

    const saved = z
      .looseObject({ carried: z.array(z.looseObject({ snapshot: z.custom<SessionSnapshot>() })) })
      .parse(await storage.get(LAST_SNAPSHOT_KEY)).carried[0]

    if (saved === undefined) {
      throw new Error('nothing was saved')
    }

    loseMachine()

    const restore = () => sandbox().restoreLostSession(runId, repo, saved.snapshot)

    const first = restore().then((answer) => {
      writeFileSync(file('since.md'), 'since\n')

      return answer
    })

    const second = restore()

    expect(await first).toEqual({ restored: true })
    expect(await second).toEqual({ restored: false })
    expect(existsSync(file('since.md'))).toBe(true)
  }, 30_000)

  test('has its saved work back at the next message, with nothing restarted', async () => {
    const { message, stop, loseMachine, file, savedCopy } = session()

    await message()
    writeFileSync(file('new.md'), 'mine\n')
    await stop()
    loseMachine()
    await message()

    expect(readFileSync(file('new.md'), 'utf8')).toBe('mine\n')

    writeFileSync(file('later.md'), 'after\n')
    await stop()
    expect(savedCopy('new.md')).toBe('mine')
    expect(savedCopy('later.md')).toBe('after')
  }, 30_000)
})

describe('a machine used while it is being deleted', () => {
  test('is kept when a turn started after its work was looked at', async () => {
    const { message, sandbox, file } = session()

    await message()

    const { seen } = await sandbox().sessionsOnDisk()

    await message()
    await sandbox().writeFile(file('late.md'), 'late\n')

    expect(await sandbox().destroy(seen)).toEqual({ outcome: 'in-use' })
    expect(existsSync(file('README.md'))).toBe(true)
  }, 30_000)

  test("is kept when a person's edit arrived after its work was looked at", async () => {
    const { runId, repo, message, sandbox, file } = session()

    await message()

    const { seen } = await sandbox().sessionsOnDisk()

    expect(await sandbox().writeWorktreeFile(runId, `${repo.dir}/late.md`, 'late\n')).toEqual({
      status: 'written',
    })

    expect(await sandbox().destroy(seen)).toEqual({ outcome: 'in-use' })
    expect(existsSync(file('README.md'))).toBe(true)
  }, 30_000)

  test('gives a turn that starts during the deletion its work back', async () => {
    const { message, stop, sandbox, file } = session()

    await message()
    writeFileSync(file('new.md'), 'mine\n')
    await stop()

    const { seen } = await sandbox().sessionsOnDisk()
    const turn = Promise.withResolvers<void>()

    onDelete = () => {
      void message().then(turn.resolve, turn.reject)
    }

    expect(await sandbox().destroy(seen)).toEqual({ outcome: 'deleted' })
    onDelete = () => {}
    await turn.promise
    expect(readFileSync(file('new.md'), 'utf8')).toBe('mine\n')
  }, 30_000)
})
