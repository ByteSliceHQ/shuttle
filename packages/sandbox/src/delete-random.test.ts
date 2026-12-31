import { afterAll, describe, expect, test } from 'bun:test'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { leftBehind, restoreSession, snapshotSession, type SessionSnapshot } from './session-sync'
import { unsavedOnDisk } from './unsaved-on-disk'
import { repoCheckoutPath, worktreeRepoPath, type ExecOptions } from './workspace'

/**
 * Whether a machine may be deleted, against random work. Two sessions share a clone and move
 * between two machines while agents commit, branch, amend, rebase, reset, stash and so on. Every
 * commit a ref or a checkout ever reached is written down. When a machine is said to be safe to
 * delete, each of those has to be in the store or on the other machine, or be one an amend or a
 * finished rebase replaced and nothing reaches any more.
 */

const REPO = 'glue'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'shuttle-random-')))

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

/** Numbers that are the same for the same seed. */
function randomFrom(seed: number) {
  let state = seed

  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648

    return state / 2_147_483_648
  }

  return {
    chance: (likely: number) => next() < likely,
    pick: <T>(items: readonly T[]): T | undefined => items[Math.floor(next() * items.length)],
  }
}

const REFUSES_REMOVALS = '#!/bin/sh\ncase "$3" in (*[!0]*) ;; (*) exit 1;; esac\n'

/** Git's clock. Two commits in the same second can be the same commit, which would hide a loss. */
let seconds = 1_800_000_000

async function sh(
  command: string,
  cwd: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const now = `${(seconds += 60)} +0000`

  const done = Bun.spawn(['bash', '-c', command], {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: process.env.PATH,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
      GIT_AUTHOR_DATE: now,
      GIT_COMMITTER_DATE: now,
      GIT_EDITOR: 'true',
    },
  })

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(done.stdout).text(),
    new Response(done.stderr).text(),
    done.exited,
  ])

  return { stdout, stderr, exitCode }
}

const lines = (text: string) => text.split('\n').filter((line) => line !== '')

/** Commits a ref, or the checkout of any worktree, leads to. Shuttle's own refs do not count. */
const REACHED = `git rev-list --exclude='refs/shuttle/*' --all`

/** The same without the stash. One that was popped is in the files again, and gone as a commit. */
const REACHED_UNSTASHED = REACHED.replace('--all', '--exclude=refs/stash --all')

class Machine {
  readonly disk: string
  /** Commits something here has led to. */
  readonly seen = new Set<string>()

  constructor(name: string) {
    this.disk = join(root, name)
    mkdirSync(join(this.disk, 'workspace/repos'), { recursive: true })
  }

  async cloneFrom(store: string): Promise<this> {
    await sh(`git clone -q --depth 1 --branch main file://${store} ${this.clone}`, this.disk)

    return this
  }

  readonly host = {
    exec: async (command: string, options?: ExecOptions) =>
      sh(command.replaceAll('/workspace', join(this.disk, 'workspace')), this.at(options?.cwd)),
  }

  private at(path = '/workspace'): string {
    return path.replace('/workspace', join(this.disk, 'workspace'))
  }

  get clone(): string {
    return this.at(repoCheckoutPath(REPO))
  }

  worktree(run: string): string {
    return this.at(worktreeRepoPath(run, REPO))
  }

  async look(): Promise<void> {
    for (const commit of lines((await sh(REACHED_UNSTASHED, this.clone)).stdout)) {
      this.seen.add(commit)
    }
  }
}

interface Session {
  readonly run: string
  at: Machine
  saved: SessionSnapshot | null
  readonly on: Set<Machine>
}

/** One thing an agent does in a worktree. What an amend or a finished rebase replaced is returned. */
async function work(dir: string, step: string, count: number, name: string): Promise<string[]> {
  const before = (await sh('git rev-parse HEAD', dir)).stdout.trim()
  const git = (command: string) => sh(command, dir)

  const commit = async () => {
    appendFileSync(join(dir, `f${count % 3}.md`), `${count}\n`)
    await git(`git add -A && git commit -q -m ${count}`)
  }

  const replacedBy = async (command: string) =>
    (await git(command)).exitCode === 0
      ? lines((await git(`git rev-list ${before} ^HEAD`)).stdout)
      : []

  switch (step) {
    case 'commit':
      await commit()
      break
    case 'edit':
      appendFileSync(join(dir, 'edit.md'), `${count}\n`)
      break
    case 'branch':
      await git(`git checkout -q -b ${name}-${count}`)
      break
    case 'backup':
      await git(`git branch backup-${count}`)
      break
    case 'switch':
      await git(
        `git checkout -q "$(git for-each-ref --format='%(refname:short)' --sort=refname refs/heads | sed -n ${1 + (count % 5)}p)"`,
      )

      break
    case 'rename':
      await git(`git branch -m "$(git branch --show-current)/${count}"`)
      break
    case 'drop-branch':
      await git(
        `git branch -D "$(git for-each-ref --format='%(refname:short)' refs/heads | sed -n ${1 + (count % 4)}p)"`,
      )

      break
    case 'detach':
      await git('git checkout -q --detach')
      await commit()
      await git('git checkout -q -')
      break
    case 'reset':
      await git('git reset -q --hard HEAD~1')
      break
    case 'soft-reset':
      await git('git reset -q --soft HEAD~1')
      break
    case 'undo':
      await git("git reset -q --hard 'HEAD@{1}'")
      break
    case 'amend':
      return replacedBy(`git commit -q --amend --allow-empty -m amended-${count}`)
    case 'rebase':
      return replacedBy('git rebase -q --force-rebase main || { git rebase --abort; false; }')
    case 'drop':
      return replacedBy('git rebase -q --onto HEAD~2 HEAD~1 || { git rebase --abort; false; }')
    case 'squash':
      return replacedBy(
        `git -c sequence.editor="perl -pi -e 's/^pick/fixup/ if \\$. > 1'" rebase -q -i main || { git rebase --abort; false; }`,
      )
    case 'abort':
      // With nothing to stop at, the rebase finishes, and there is none to abort.
      return replacedBy(
        `git -c sequence.editor="perl -pi -e 's/^pick/edit/'" rebase -q -i main; ! git rebase --abort`,
      )
    case 'stash':
      await git('git stash -u')
      break
    case 'pop':
      await git('git stash pop || git checkout -q -f')
      break
    case 'worktree':
      await git(
        `git worktree add -q -b wt-${count} .claude/${count} && cd .claude/${count} && git commit -q --allow-empty -m ${count}`,
      )

      break
    case 'drop-worktree':
      await git(
        'git worktree remove --force "$(git worktree list --porcelain | sed -n \'s/^worktree //p\' | grep /.claude/ | head -1)"',
      )

      break
    default:
      throw new Error(`no such step: ${step}`)
  }

  return []
}

/** How often each step comes up, next to the others. Keeping a branch and then rewriting is likely. */
const LIKELY = {
  commit: 5,
  backup: 4,
  amend: 5,
  abort: 3,
  branch: 3,
  switch: 3,
  rebase: 2,
  move: 2,
  save: 1,
  drop: 1,
  squash: 1,
  edit: 1,
  rename: 1,
  detach: 1,
  reset: 1,
  undo: 1,
  stash: 1,
  pop: 1,
  worktree: 1,
  'soft-reset': 1,
  'drop-branch': 1,
  'drop-worktree': 1,
}

const STEPS = Object.entries(LIKELY).flatMap(([step, times]) =>
  Array.from({ length: times }, () => step),
)

/** Plays one sequence, and tries to delete a machine now and then. Returns how often it could be. */
async function play(seed: number, length: number): Promise<{ deleted: number; kept: number }> {
  const random = randomFrom(seed)
  const store = join(root, `store-${seed}.git`)
  const start = join(root, `start-${seed}`)
  const answers = { deleted: 0, kept: 0 }
  let made = 0

  /** Those an amend or a finished rebase replaced, on whichever machine. */
  const replaced = new Set<string>()

  mkdirSync(start)

  await sh(
    `git init -q -b main && echo .claude/ > .gitignore && git add -A && git commit -q -m base && git clone -q --bare . ${store}`,
    start,
  )

  // Some stores refuse to remove a ref.
  if (seed % 3 === 0) {
    await Bun.write(join(store, 'hooks/update'), REFUSES_REMOVALS)
    chmodSync(join(store, 'hooks/update'), 0o755)
  }

  const remoteOf = (session: Session) => ({
    url: `file://${store}`,
    headers: {},
    refs: `refs/shuttle/sessions/${session.run}/`,
  })

  const machine = () => new Machine(`machine-${seed}-${(made += 1)}`).cloneFrom(store)
  let machines = [await machine(), await machine()]

  const settle = async (session: Session, at: Machine) => {
    session.at = at
    session.on.add(at)

    if (session.saved === null) {
      await sh(
        `git worktree add -q -B shuttle/${session.run}/${REPO} ${at.worktree(session.run)} main`,
        at.clone,
      )
    } else {
      await restoreSession(at.host, session.run, remoteOf(session), session.saved)
    }
  }

  /** Saves the session where it is. Not while it is on no branch, or in the middle of something. */
  const save = async (session: Session): Promise<boolean> => {
    try {
      session.saved = await snapshotSession(
        session.at.host,
        session.run,
        REPO,
        remoteOf(session),
        'main',
        session.saved,
      )

      return true
    } catch {
      return false
    }
  }

  const sessions: Session[] = []

  for (const run of ['one', 'two']) {
    const [at] = machines
    const session: Session = { run, at: at ?? (await machine()), saved: null, on: new Set() }

    sessions.push(session)
    await settle(session, session.at)

    for (const count of [-2, -1]) {
      await work(session.at.worktree(run), 'commit', count, run)
    }
  }

  /** What deleting a machine asks, as `deleteMachine` and `confirmWorkSaved` do. */
  const mayDelete = async (at: Machine): Promise<boolean> => {
    const here = sessions.filter((session) => session.on.has(at))

    for (const session of here) {
      const moved = session.at !== at

      if (!moved && !(await save(session))) {
        return false
      }

      if ((await leftBehind(at.host, session.run, REPO, moved)).length > 0) {
        return false
      }
    }

    const latest = here.flatMap(({ saved }) => (saved === null ? [] : [saved.snapshotSha]))

    return (await unsavedOnDisk(at.host, latest)).length === 0
  }

  for (let count = 1; count <= length; count += 1) {
    const session = random.pick(sessions)
    const step = random.pick(STEPS)

    if (session === undefined || step === undefined) {
      break
    }

    if (step === 'save') {
      await save(session)
    } else if (step === 'move') {
      const to = machines.find((each) => each !== session.at)

      if (to !== undefined && (await save(session))) {
        await settle(session, to)
      }
    } else {
      // Now and then someone still works in the copy the session left.
      const at = random.chance(0.1) ? (random.pick([...session.on]) ?? session.at) : session.at
      const own = random.chance(0.5) ? `shuttle/${session.run}/${REPO}` : session.run

      for (const commit of await work(at.worktree(session.run), step, count, own)) {
        replaced.add(commit)
      }
    }

    for (const each of machines) {
      await each.look()
    }

    // The last two steps are to delete one machine, then the other.
    const last = length - count

    if (last > 1 && !random.chance(0.1)) {
      continue
    }

    const target = last > 1 ? random.pick(machines) : machines[0]

    if (target === undefined || !(await mayDelete(target))) {
      answers.kept += 1
      continue
    }

    answers.deleted += 1

    const others = machines.filter((each) => each !== target)
    const reached = new Set(lines((await sh(REACHED, target.clone)).stdout))

    // Only what the saves on record hold: any other ref in the store is on its way out.
    const saves = sessions.flatMap(({ saved }) =>
      saved === null ? [] : [saved.snapshotSha, ...saved.branches.map(({ sha }) => sha)],
    )

    const stored = new Set(lines((await sh(`git rev-list ${saves.join(' ')}`, store)).stdout))
    const lost: string[] = []

    for (const commit of new Set([...target.seen, ...reached])) {
      // Another machine answers for what it has when its own turn comes.
      const there = await Promise.all(
        others.map(async (each) => (await sh(`git cat-file -e ${commit}`, each.clone)).exitCode),
      )

      if (stored.has(commit) || there.includes(0)) {
        continue
      }

      // One that was replaced may go when nothing here leads to it, or only the branch of a session
      // that moved away: what became of that since is on the machine the session went to.
      const leading = await sh(
        `git for-each-ref --format='%(refname)' --contains ${commit} refs/heads refs/tags refs/stash`,
        target.clone,
      )

      const alone = lines(leading.stdout).every((name) =>
        sessions.some(
          ({ run, at }) => at !== target && name.startsWith(`refs/heads/shuttle/${run}`),
        ),
      )

      if (!(replaced.has(commit) && alone)) {
        lost.push(commit)
      }
    }

    expect({ seed, count, lost }).toEqual({ seed, count, lost: [] })

    rmSync(target.disk, { recursive: true })
    machines = [...others, await machine()]

    for (const each of sessions) {
      each.on.delete(target)

      if (each.at === target) {
        const back = random.pick(machines)

        if (back !== undefined) {
          await settle(each, back)
          expect(existsSync(each.at.worktree(each.run))).toBe(true)
        }
      }
    }
  }

  for (const each of machines) {
    rmSync(each.disk, { recursive: true, force: true })
  }

  return answers
}

/** Short sequences, and many: a machine that has to be kept tells nothing of what would be lost. */
const SEQUENCES = 60
const STEPS_EACH = 10
const AT_ONCE = 6

describe('deleting a machine after random work', () => {
  test('loses no commit a branch, a tag or a checkout ever led to', async () => {
    const seeds = Array.from({ length: SEQUENCES }, (_, index) => index + 1)
    const answers = { deleted: 0, kept: 0 }

    const playNext = async (): Promise<void> => {
      const seed = seeds.shift()

      if (seed === undefined) {
        return
      }

      const { deleted, kept } = await play(seed, STEPS_EACH)

      answers.deleted += deleted
      answers.kept += kept
      await playNext()
    }

    await Promise.all(Array.from({ length: AT_ONCE }, playNext))

    // Both have to come up often, or the sequences show nothing.
    expect(answers.deleted).toBeGreaterThan(SEQUENCES / 4)
    expect(answers.kept).toBeGreaterThan(SEQUENCES / 4)
  }, 180_000)
})
