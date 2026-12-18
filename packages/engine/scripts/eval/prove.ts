import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { checkName, type Check, type Task } from './task'

type Files = Readonly<Record<string, string>>

/** How long a command may take when its check does not say. */
const DEFAULT_TIMEOUT_MS = 120_000

/** `files` written into a directory of their own for as long as `use` takes. */
async function withRepository<Result>(
  files: Files,
  use: (dir: string) => Promise<Result>,
): Promise<Result> {
  const dir = await mkdtemp(join(tmpdir(), 'shuttle-eval-task-'))

  try {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true })
      await writeFile(join(dir, path), content)
    }

    return await use(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Whether `command` exits 0 in `dir`, run as the harness runs it in a sandbox. */
async function succeeds(dir: string, command: string, timeoutMs: number): Promise<boolean> {
  const child = Bun.spawn(['bash', '-c', command], {
    cwd: dir,
    stdout: 'ignore',
    stderr: 'ignore',
    timeout: timeoutMs,
  })

  return (await child.exited) === 0
}

/**
 * Whether a check holds for a repository that started as `task.files` and is now `now`. Null for
 * a check on what the session said or proposed: there is no session here.
 */
async function holds(task: Task, check: Check, now: Files, dir: string): Promise<boolean | null> {
  if ('run' in check) {
    const seconds = check.timeoutSeconds

    return succeeds(dir, check.run, seconds === undefined ? DEFAULT_TIMEOUT_MS : seconds * 1000)
  }

  if ('exists' in check) {
    return now[check.exists] !== undefined
  }

  if ('changed' in check) {
    return now[check.changed] !== task.files[check.changed]
  }

  if ('unchanged' in check) {
    return now[check.unchanged] === task.files[check.unchanged]
  }

  return null
}

/** The task's checks that fail once the repository is as `work` leaves it. */
async function failing(task: Task, work: Files): Promise<readonly string[]> {
  const now = { ...task.files, ...work }

  return withRepository({ ...now, ...task.hidden }, async (dir) => {
    const failed: string[] = []

    for (const check of task.checks) {
      if ((await holds(task, check, now, dir)) === false) {
        failed.push(checkName(check))
      }
    }

    return failed
  })
}

/**
 * What is wrong with a task as a test of anything, found out on this machine with no session: its
 * checks must fail on the files it starts from and pass once its `solution` is laid over them.
 * Empty when the task is sound. It needs whatever the task's commands need, such as Node.
 */
export async function proveTask(task: Task): Promise<readonly string[]> {
  if (Object.keys(task.solution).length === 0) {
    return ['it has no solution to prove it with']
  }

  const untouched = await failing(task, {})
  const solved = await failing(task, task.solution)

  return [
    ...(untouched.length === 0 ? ['every check passes before any work is done'] : []),
    ...solved.map((name) => `"${name}" fails with the solution in place`),
  ]
}
