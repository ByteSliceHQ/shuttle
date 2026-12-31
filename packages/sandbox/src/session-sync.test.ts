import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { gitAuthEnv } from '@shuttle/git/git-auth'
import { quietGitEnv, runSync, serveGit } from '@shuttle/git/store/testing/smart-http'

import {
  parseSnapshot,
  restoreSession,
  sessionRemoteRefs,
  snapshotSession,
  type SyncHost,
} from './session-sync'
import { repoCheckoutPath, worktreeRepoPath, type ExecOptions } from './workspace'

const RUN = 'o-orgA-session_1'
const REPO = 'glue'
const BRANCH = `shuttle/${RUN}/${REPO}`
const LAYER_2 = `shuttle/${RUN}-stack/${REPO}/2`

const roots: string[] = []

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `shuttle-sync-${label}-`))
  roots.push(root)

  return root
}

/** A bare repository with one commit on main, standing in for Code Storage. */
function createRemote(): string {
  const root = tempDir('remote')
  const seed = join(root, 'seed')
  const bare = join(root, 'remote.git')

  const sh = (command: string, cwd: string) => {
    const result = Bun.spawnSync(['bash', '-c', command], {
      cwd,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root },
    })

    if (result.exitCode !== 0) {
      throw new Error(`${command}\n${result.stderr.toString()}`)
    }
  }

  mkdirSync(seed, { recursive: true })
  writeFileSync(join(seed, 'README.md'), 'base\n')
  writeFileSync(join(seed, 'old.txt'), 'to be deleted\n')
  writeFileSync(join(seed, '.gitignore'), 'node_modules/\n')

  sh(
    'git init -q -b main && git config user.email t@t && git config user.name t && git add -A && git commit -q -m base',
    seed,
  )

  sh(`git clone -q --bare ${seed} ${bare}`, root)

  return bare
}

/** A sandbox: its own disk, with `/workspace` remapped to a temp dir, and the repo cloned. */
function createSandbox(label: string, remote: string) {
  const root = tempDir(label)
  const local = (path: string) => path.replace(/^\/workspace(?=\/|$)/, join(root, 'workspace'))

  const sh = (command: string, cwd = '/workspace') => {
    mkdirSync(local(cwd), { recursive: true })

    // The scripts name /workspace paths directly, so they are remapped here too.
    const result = Bun.spawnSync(
      ['bash', '-c', command.replaceAll('/workspace', local('/workspace'))],
      {
        cwd: local(cwd),
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root },
      },
    )

    return {
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      exitCode: result.exitCode,
    }
  }

  const host: SyncHost = {
    exec: async (command, options?: ExecOptions) => sh(command, options?.cwd),
  }

  const worktree = worktreeRepoPath(RUN, REPO)

  const git = (command: string) => {
    const result = sh(command, worktree)

    if (result.exitCode !== 0) {
      throw new Error(`${command}\n${result.stderr || result.stdout}`)
    }

    return result.stdout.trim()
  }

  const clone = sh(
    `git clone -q ${remote} ${repoCheckoutPath(REPO)} && git -C ${repoCheckoutPath(REPO)} config user.email t@t && git -C ${repoCheckoutPath(REPO)} config user.name t`,
  )

  if (clone.exitCode !== 0) {
    throw new Error(clone.stderr)
  }

  return {
    host,
    git,
    sh,
    path: (file: string) => join(local(worktree), file),
    write: (file: string, content: string) => {
      const target = join(local(worktree), file)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content)
    },
  }
}

/** What a person would see in the worktree: branch, commit, and the state of every file. */
function describeWorktree(sandbox: ReturnType<typeof createSandbox>) {
  return {
    branch: sandbox.git('git symbolic-ref --short HEAD'),
    head: sandbox.git('git rev-parse HEAD'),
    status: sandbox.git('git status --porcelain --untracked-files=all'),
    branches: sandbox.git(
      `git for-each-ref --format='%(refname:short) %(objectname)' refs/heads/shuttle/`,
    ),
    config: sandbox.git(String.raw`git config --get-regexp '^branch\.shuttle/' | sort`),
  }
}

/** The paths a `git status --porcelain` listing names, whatever state each is in. */
function changedPaths(status: string): string[] {
  return status
    .split('\n')
    .map((entry) => entry.slice(3))
    .toSorted()
}

describe('moving a session between sandboxes', () => {
  const remote = createRemote()
  // A host with a hidden namespace for session work: nothing under refs/heads is written.
  const access = { url: remote, headers: {}, refs: `refs/shuttle/sessions/${RUN}/` }
  const alice = createSandbox('alice', remote)
  const bob = createSandbox('bob', remote)

  // Alice's session: two stack layers with their config, then work in progress on the second.
  alice.sh(
    `git -C ${repoCheckoutPath(REPO)} worktree add -q -B ${BRANCH} ${worktreeRepoPath(RUN, REPO)} HEAD`,
  )

  alice.git(
    `git config branch.${BRANCH}.shuttleBase "$(git rev-parse HEAD)" && git config branch.${BRANCH}.shuttleLayer 1 && git config branch.${BRANCH}.shuttleParent main`,
  )

  alice.write('src/app.ts', 'export const layer = 1\n')
  alice.git('git add -A && git commit -q -m "layer one"')

  alice.git(
    `git checkout -q -b ${LAYER_2} && git config branch.${LAYER_2}.shuttleLayer 2 && git config branch.${LAYER_2}.shuttleParent ${BRANCH}`,
  )

  alice.write('src/app.ts', 'export const layer = 2\n')
  alice.git('git add -A && git commit -q -m "layer two"')
  // Another session's branch in the same clone must not travel with this one: it saves its own.
  alice.sh(`mkdir -p ${worktreeRepoPath('o-orgA-session_other', REPO)}`)
  alice.git('git branch shuttle/o-orgA-session_other/glue')

  // Uncommitted: an edit, a staged new file, an untracked file, a deletion, and an ignored file.
  alice.write('src/app.ts', 'export const layer = 2\nexport const wip = true\n')
  alice.write('staged.txt', 'staged\n')
  alice.git('git add staged.txt')
  // A same-size edit in the same index timestamp tick must still reach the snapshot.
  alice.write('staged.txt', 'second\n')
  alice.write('notes/untracked.md', 'untracked\n')
  alice.git('rm old.txt')
  alice.write('node_modules/dep/index.js', 'ignored\n')
  alice.write('.gitignore', 'node_modules/\n*.log\n')
  alice.write('private.log', 'kept\n')
  alice.git('git add -f private.log')

  const before = describeWorktree(alice)
  let snapshot: Awaited<ReturnType<typeof snapshotSession>>

  test('a snapshot records the branches and leaves the worktree exactly as it was', async () => {
    snapshot = await snapshotSession(alice.host, RUN, REPO, access)

    expect(snapshot.head).toBe(LAYER_2)
    expect(snapshot.headSha).toBe(before.head)
    expect(snapshot.snapshotSha).not.toBe(before.head)

    expect(snapshot.branches.map((branch) => branch.name).toSorted()).toEqual(
      [BRANCH, LAYER_2].toSorted(),
    )

    expect(snapshot.config.map(({ key }) => key).toSorted()).toEqual(
      [
        `branch.${BRANCH}.shuttlebase`,
        `branch.${BRANCH}.shuttlelayer`,
        `branch.${BRANCH}.shuttleparent`,
        `branch.${LAYER_2}.shuttlelayer`,
        `branch.${LAYER_2}.shuttleparent`,
      ].toSorted(),
    )

    // Taking it changed nothing Alice can see, staged or not.
    expect(describeWorktree(alice)).toEqual(before)
    expect(alice.git('git diff --cached --name-only')).toBe('private.log\nstaged.txt')
    expect(alice.git(`git show ${snapshot.snapshotSha}:staged.txt`)).toBe('second')
    expect(alice.git(`git show ${snapshot.snapshotSha}:private.log`)).toBe('kept')
  })

  test('the snapshot is pushed only under the session', async () => {
    const refs = Bun.spawnSync(['git', 'ls-remote', remote]).stdout.toString()
    const { work, branches } = sessionRemoteRefs(access.refs, REPO)

    expect(refs).toContain(work)
    // The run id appears once in a remote name, which keeps it short enough for every store.
    expect(refs).toContain(`${branches}s/${REPO}\n`)
    expect(refs).toContain(`${branches}s-stack/${REPO}/2\n`)
    expect(refs).not.toContain('session_other')
    // The normal branch is untouched, and no branch was made.
    expect(refs.split('\n').filter((line) => line.includes('refs/heads/'))).toHaveLength(1)
  })

  test('restoring it in another sandbox rebuilds the same worktree', async () => {
    await restoreSession(bob.host, RUN, access, snapshot)

    const restored = describeWorktree(bob)

    expect(restored.branch).toBe(before.branch)
    expect(restored.head).toBe(before.head)
    expect(restored.config).toBe(before.config)

    expect(restored.branches).toBe(
      before.branches
        .split('\n')
        .filter((line) => !line.includes('session_other'))
        .join('\n'),
    )

    // Staged work is uncommitted here. A restored ignored file stays on disk but not in status.
    expect(readFileSync(bob.path('private.log'), 'utf8')).toBe('kept\n')

    expect(changedPaths(restored.status)).toEqual(
      changedPaths(before.status).filter((path) => path !== 'private.log'),
    )

    expect(readFileSync(bob.path('src/app.ts'), 'utf8')).toBe(
      'export const layer = 2\nexport const wip = true\n',
    )

    expect(readFileSync(bob.path('notes/untracked.md'), 'utf8')).toBe('untracked\n')
    expect(readFileSync(bob.path('staged.txt'), 'utf8')).toBe('second\n')
    expect(existsSync(bob.path('old.txt'))).toBe(false)
    // Dependencies are not carried.
    expect(existsSync(bob.path('node_modules'))).toBe(false)
    // Nothing was committed to make this happen.
    expect(bob.git('git log --oneline').split('\n')).toHaveLength(3)
  })

  test('work goes back to the first sandbox, replacing what it had left', async () => {
    bob.write('src/app.ts', 'export const layer = 2\nexport const wip = "bob"\n')
    bob.git('git add -A && git commit -q -m "bob finishes layer two"')
    bob.write('notes/untracked.md', 'bob edited\n')

    const fromBob = await snapshotSession(bob.host, RUN, REPO, access)

    // Alice's sandbox still has her old worktree, with a stray file she never snapshotted.
    alice.write('stray.txt', 'left behind\n')

    await restoreSession(alice.host, RUN, access, fromBob)

    expect(alice.git('git rev-parse HEAD')).toBe(bob.git('git rev-parse HEAD'))
    expect(readFileSync(alice.path('notes/untracked.md'), 'utf8')).toBe('bob edited\n')
    expect(existsSync(alice.path('stray.txt'))).toBe(false)
    expect(describeWorktree(alice).status).toBe(describeWorktree(bob).status)
  })
})

describe('a branch another session here may also use', () => {
  const remote = createRemote()
  const access = { url: remote, headers: {}, refs: `refs/shuttle/sessions/${RUN}/` }
  const alice = createSandbox('alice-shared', remote)
  const saved = `shuttle/${RUN}-saved`
  const names = ['ahead', 'behind', 'parted', 'same', 'under']

  alice.sh(
    `git -C ${repoCheckoutPath(REPO)} worktree add -q -B ${BRANCH} ${worktreeRepoPath(RUN, REPO)} HEAD`,
  )

  for (const name of names) {
    alice.git(`git checkout -q -b ${name} main && git commit -q --allow-empty -m "${name} saved"`)
  }

  test('is moved forward, or has the saved one put beside it where that would lose something', async () => {
    const bob = createSandbox('bob-shared', remote)
    const clone = repoCheckoutPath(REPO)
    alice.git(`git push -q ${remote} ahead:refs/test/ahead same:refs/test/same`)

    const made = bob.sh(
      [
        'set -e',
        `cd ${clone}`,
        `git fetch -q ${remote} refs/test/ahead:ahead refs/test/same:same`,
        'commit() { git commit-tree "$(git rev-parse main^{tree})" -p "$1" -m "$2"; }',
        'git branch -f ahead "$(commit ahead newer)"',
        'git branch behind main',
        'git branch parted "$(commit main other)"',
        'git branch under/here main',
      ].join('\n'),
    )

    expect(made.stderr).toBe('')

    const tips = () =>
      bob.sh("git for-each-ref --format='%(refname:short) %(objectname)' refs/heads", clone).stdout

    const landed: Record<string, string> = {}

    for (const name of names) {
      const before = tips()

      alice.git(`git checkout -q ${name}`)

      await restoreSession(
        bob.host,
        RUN,
        access,
        await snapshotSession(alice.host, RUN, REPO, access),
      )

      landed[name] = bob.git('git symbolic-ref --short HEAD')

      expect(bob.git('git rev-parse HEAD')).toBe(alice.git('git rev-parse HEAD'))
      expect(bob.git('git status --porcelain')).toBe('')

      const now = tips().split('\n')

      // Nothing that was here moved, but for the one that only had to go forward.
      expect(
        before.split('\n').filter((line) => !now.includes(line) && !line.startsWith('behind ')),
      ).toEqual([])
    }

    expect(landed).toEqual({
      ahead: `${saved}/ahead`,
      behind: 'behind',
      parted: `${saved}/parted`,
      same: 'same',
      under: `${saved}/under`,
    })
  }, 30_000)
})

describe('parseSnapshot', () => {
  test('reads each record and keeps config values with spaces', () => {
    expect(
      parseSnapshot(
        'glue',
        'HEAD shuttle/r/glue\nHEADSHA aaa\nSNAPSHOT bbb\nBRANCH aaa shuttle/r/glue\nCONFIG branch.shuttle/r/glue.shuttleparent a b\n',
      ),
    ).toEqual({
      repoName: 'glue',
      head: 'shuttle/r/glue',
      headSha: 'aaa',
      snapshotSha: 'bbb',
      branches: [{ name: 'shuttle/r/glue', sha: 'aaa' }],
      apart: [],
      gone: [],
      config: [{ key: 'branch.shuttle/r/glue.shuttleparent', value: 'a b' }],
    })
  })

  test('a worktree that reported nothing is an error', () => {
    expect(() => parseSnapshot('glue', '')).toThrow('reported no branch')
  })
})

describe('saving a session to a smart-HTTP store', () => {
  test('pushes under the refs the store names, sending the credential from the environment only', async () => {
    const server = serveGit('sync-token')
    const bare = server.create('acme/glue')
    const root = tempDir('http')
    const local = (path: string) => path.replace(/^\/workspace(?=\/|$)/, join(root, 'workspace'))

    const remote = {
      url: server.url('acme/glue'),
      headers: { Authorization: 'Bearer sync-token' },
      refs: `refs/heads/sessions/${RUN}/`,
    }

    // A sandbox that runs commands without blocking, since the server answers in this process,
    // with the environment each command was given.
    const host: SyncHost = {
      exec: async (command, options?: ExecOptions) => {
        const cwd = local(options?.cwd ?? '/workspace')

        mkdirSync(cwd, { recursive: true })

        const child = Bun.spawn(
          ['bash', '-c', command.replaceAll('/workspace', local('/workspace'))],
          {
            cwd,
            env: { ...quietGitEnv(root), ...options?.env },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        )

        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ])

        return { stdout, stderr, exitCode }
      },
    }

    try {
      runSync(['git', 'clone', '-q', createRemote(), join(root, 'seed')], root, root)
      runSync(['git', 'push', '-q', bare, 'main'], join(root, 'seed'), root)

      const worktree = worktreeRepoPath(RUN, REPO)

      expect(
        (
          await host.exec(
            [
              `git clone -q ${remote.url} ${repoCheckoutPath(REPO)}`,
              `git -C ${repoCheckoutPath(REPO)} worktree add -q -B ${BRANCH} ${worktree} HEAD`,
              `echo wip > ${worktree}/wip.txt`,
            ].join(' && '),
            { env: gitAuthEnv([remote]) },
          )
        ).exitCode,
      ).toBe(0)

      const snapshot = await snapshotSession(host, RUN, REPO, remote)
      const refs = runSync(['git', 'for-each-ref', '--format=%(refname)'], bare, root)

      expect(refs).toContain(sessionRemoteRefs(remote.refs, REPO).work)
      expect(refs).toContain(`${sessionRemoteRefs(remote.refs, REPO).branches}s/${REPO}`)
      expect(runSync(['git', 'show', `${snapshot.snapshotSha}:wip.txt`], bare, root)).toBe('wip')
      expect(server.requests.length).toBeGreaterThan(0)
      expect(server.requests.every((request) => request.authorized)).toBe(true)

      expect(readFileSync(local(`${repoCheckoutPath(REPO)}/.git/config`), 'utf8')).not.toContain(
        'sync-token',
      )
    } finally {
      server.stop()
    }
  })
})

/**
 * A save is read by whichever version the session runs on next: an older one while a release rolls
 * out, or after it is rolled back. This is how 0.42 restores one, written out so that it stays as
 * it was. It goes when no host can still be on 0.42.
 */
async function restoreAsBefore(
  sandbox: ReturnType<typeof createSandbox>,
  remote: { url: string; refs: string },
  snapshot: Awaited<ReturnType<typeof snapshotSession>>,
) {
  const target = worktreeRepoPath(RUN, REPO)

  const branches = snapshot.branches.map(
    ({ name }) => `+${remote.refs}b/s${name.slice(`shuttle/${RUN}`.length)}:refs/heads/${name}`,
  )

  const script = [
    'set -e',
    `git fetch --quiet --force ${remote.url} +${remote.refs}w/${REPO}:refs/shuttle/snapshots/${RUN}/${REPO} ${branches.join(' ')}`,
    `git worktree add --quiet --force ${target} ${snapshot.head}`,
    `git -C ${target} restore --source=refs/shuttle/snapshots/${RUN}/${REPO} --worktree --no-overlay -- .`,
    ...snapshot.config.map(({ key, value }) => `git -C ${target} config '${key}' '${value}'`),
  ].join('\n')

  const restored = await sandbox.host.exec(script, { cwd: repoCheckoutPath(REPO) })

  expect(restored).toMatchObject({ stderr: '', exitCode: 0 })
}

test('the version before can restore a save, also over one of its own', async () => {
  const store = createRemote()
  const remote = { url: store, headers: {}, refs: `refs/shuttle/sessions/${RUN}/` }
  const first = createSandbox('newer', store)

  first.sh(
    `git worktree add -q -b ${BRANCH} ${worktreeRepoPath(RUN, REPO)}`,
    repoCheckoutPath(REPO),
  )

  first.write('one.md', 'one\n')
  first.git('git add -A && git commit -q -m one')

  // What an older save left in the store: a ref for each branch, one since renamed.
  first.git(`git push -q ${store} HEAD:${remote.refs}b/s/${REPO} HEAD:${remote.refs}b/s/old`)

  first.git(`git branch ${LAYER_2}`)
  first.git(`git branch shuttle/${RUN}/old/renamed`)
  first.write('two.md', 'two\n')
  first.git('git add -A && git commit -q -m two')
  first.write('three.md', 'not committed\n')

  const snapshot = await snapshotSession(first.host, RUN, REPO, remote)
  const second = createSandbox('older', store)

  await restoreAsBefore(second, remote, snapshot)
  expect(describeWorktree(second)).toEqual(describeWorktree(first))
  expect(readFileSync(second.path('three.md'), 'utf8')).toBe('not committed\n')
})

/** A store that takes any ref and lets none be removed, until `allow` is called. */
function refusesRemovals(store: string) {
  const hook = join(store, 'hooks/update')

  mkdirSync(dirname(hook), { recursive: true })
  writeFileSync(hook, '#!/bin/sh\ncase "$3" in (*[!0]*) ;; (*) exit 1;; esac\n', { mode: 0o755 })

  return { allow: () => rmSync(hook) }
}

/** A session with the branches `a` and `b` of its own, saved once. */
async function savedOnce(store: string) {
  const remote = { url: store, headers: {}, refs: `refs/shuttle/sessions/${RUN}/` }
  const sandbox = createSandbox('branches', store)
  const own = (name: string) => `shuttle/${RUN}/${name}`

  sandbox.sh(
    `git worktree add -q -b ${BRANCH} ${worktreeRepoPath(RUN, REPO)}`,
    repoCheckoutPath(REPO),
  )

  for (const name of ['a', 'b']) {
    sandbox.git(
      `git checkout -q -b ${own(name)} main && git commit -q --allow-empty -m ${name} && git checkout -q ${BRANCH}`,
    )
  }

  const save = (last: Awaited<ReturnType<typeof snapshotSession>> | null) =>
    snapshotSession(sandbox.host, RUN, REPO, remote, 'main', last)

  return {
    sandbox,
    remote,
    own,
    save,
    first: await save(null),
    /** The branches the store has a ref for. */
    stored: () =>
      sandbox
        .git(`git ls-remote ${store} '${remote.refs}b/*' | cut -f 2`)
        .split('\n')
        .map((ref) => own(ref.slice(`${remote.refs}b/s/`.length))),
    /** The session's branches where `snapshot` was restored, on a disk of its own. */
    restored: async (snapshot: Awaited<ReturnType<typeof snapshotSession>>) => {
      const other = createSandbox('elsewhere', store)

      await restoreSession(other.host, RUN, remote, snapshot)

      return describeWorktree(other).branches
    },
  }
}

describe('a branch the session no longer has', () => {
  test('leaves the store with the save after the one that names it as gone', async () => {
    const { sandbox, remote, own, save, first, stored, restored } = await savedOnce(createRemote())

    sandbox.git(`git branch -q -D ${own('a')}`)

    const second = await save(first)

    // Still there: were this save cut off, the one on record would be restored, by either version.
    expect(second.gone).toEqual([own('a')])
    expect(stored()).toContain(own('a'))
    await restoreAsBefore(createSandbox('older', remote.url), remote, first)

    // It does not come back with the save that names it as gone.
    expect(await restored(second)).toBe(describeWorktree(sandbox).branches)

    const third = await save(second)

    expect(third.gone).toEqual([])
    expect(stored()).toEqual([own('b'), BRANCH])
  }, 30_000)

  test('does not stop the save when the store refuses to remove it, which is tried again', async () => {
    const store = createRemote()
    const removals = refusesRemovals(store)
    const { sandbox, own, save, first, stored, restored } = await savedOnce(store)

    sandbox.git(`git branch -q -D ${own('a')}`)

    const second = await save(first)
    const third = await save(second)

    expect(third.gone).toEqual([own('a')])
    expect(await restored(third)).toBe(describeWorktree(sandbox).branches)

    removals.allow()
    expect((await save(third)).gone).toEqual([])
    expect(stored()).toEqual([own('b'), BRANCH])
  }, 30_000)

  test('does not stop the save of one renamed under it, also where the store keeps it', async () => {
    const store = createRemote()
    const removals = refusesRemovals(store)
    const { sandbox, own, save, first, stored, restored } = await savedOnce(store)

    sandbox.git(`git branch -m ${own('a')} ${own('a/deeper')}`)
    sandbox.git(`git branch -m ${own('b')} ${own('c')}`)
    // Also the one checked out.
    sandbox.git(`git checkout -q ${own('a/deeper')} && git branch ${own('a/other')} HEAD~1`)

    const second = await save(first)

    expect(second.apart?.map(({ name }) => name).toSorted()).toEqual([
      own('a/deeper'),
      own('a/other'),
    ])

    expect(await restored(second)).toBe(describeWorktree(sandbox).branches)

    removals.allow()

    const third = await save(second)

    expect(third).toMatchObject({ apart: [], gone: [] })
    expect(stored()).toEqual([own('a/deeper'), own('a/other'), own('c'), BRANCH])
    expect(await restored(third)).toBe(describeWorktree(sandbox).branches)
  }, 30_000)
})
