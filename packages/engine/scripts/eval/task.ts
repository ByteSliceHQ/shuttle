import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'

import { z } from 'zod'

/** A file inside the task's repository, as a person would write it: `src/cart.js`. */
const RepoPath = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (path) =>
      !path.startsWith('/') && path.split('/').every((part) => part !== '' && part !== '..'),
    'a path inside the repository, with no leading "/" and no ".."',
  )

const Pattern = z
  .string()
  .min(1)
  .refine((source) => {
    try {
      // Built only to find out whether it can be.
      return new RegExp(source, 'i').source !== ''
    } catch {
      return false
    }
  }, 'a regular expression')

/**
 * One thing that must be true of the outcome. Nothing here looks at how the work was done: a
 * check reads the repository, runs a command in it, or reads what the session said.
 */
const Check = z.union([
  /** A shell command, run in the repository once the session is quiet, that must exit 0. */
  z.strictObject({
    run: z.string().min(1),
    name: z.string().min(1).optional(),
    timeoutSeconds: z.number().int().positive().max(900).optional(),
  }),
  /** A file that must be there. */
  z.strictObject({ exists: RepoPath }),
  /** A file that must differ from what the task started with (or be new, or be gone). */
  z.strictObject({ changed: RepoPath }),
  /** A file that must be as the task started with it. */
  z.strictObject({ unchanged: RepoPath }),
  /** No file the task started with changed, and none was added. */
  z.strictObject({ untouched: z.literal(true) }),
  /** What the session said to the person must match this pattern, whatever its case. */
  z.strictObject({ reply: Pattern }),
  /** Whether the session proposed a pull request. */
  z.strictObject({ pullRequest: z.boolean() }),
])

export type Check = z.infer<typeof Check>

/** What a check is called in a report: its own name, or what it says. */
export function checkName(check: Check): string {
  if ('run' in check) {
    return check.name ?? check.run
  }

  if ('exists' in check) {
    return `${check.exists} exists`
  }

  if ('changed' in check) {
    return `${check.changed} changed`
  }

  if ('unchanged' in check) {
    return `${check.unchanged} unchanged`
  }

  if ('untouched' in check) {
    return 'nothing changed'
  }

  if ('reply' in check) {
    return `the reply matches /${check.reply}/i`
  }

  return check.pullRequest ? 'a pull request was proposed' : 'no pull request was proposed'
}

const Files = z.record(RepoPath, z.string())

const TASK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

/** A task as it is written down: `task.json` in a task's directory, or a `.json` file. */
const TaskFile = z.strictObject({
  /** Left out, it is the directory's or file's name. */
  id: z.string().regex(TASK_ID).optional(),
  /** What a person would type. */
  goal: z.string().trim().min(1),
  timeLimitMinutes: z.number().positive().max(240).default(15),
  /** Messages the person sends later: after the delay, or when the session goes quiet before it. */
  messages: z
    .array(
      z.strictObject({ afterSeconds: z.number().nonnegative(), text: z.string().trim().min(1) }),
    )
    .default([]),
  /**
   * What the person answers when the session asks them something. Null, the default, leaves the
   * question to the agent's judgment, as "use your judgment" does in the app.
   */
  whenAsked: z.string().trim().min(1).nullable().default(null),
  checks: z.array(Check).min(1),
  /**
   * A folder on the deployment, by name or id, with the task's repository already linked: the
   * session starts in it on the goal, as a person's would. Left out, the session starts in a
   * folder with no repository and the task's `files` are written into its scratch repository.
   */
  folder: z.string().min(1).optional(),
  /** The repository the task starts from, beside what is in the task's `files/` directory. */
  files: Files.default({}),
  /**
   * Files written into the repository after the session is quiet and before the checks that run
   * commands, such as a test the agents must not see. Beside the task's `hidden/` directory.
   */
  hidden: Files.default({}),
  /**
   * Files that do the task, laid over `files`. They are never sent to a deployment: they are how
   * `proveTask` finds out that the checks can be passed. Beside the task's `solution/` directory.
   */
  solution: Files.default({}),
})

/** One task of an eval: what to ask, what to start from, and what must be true afterwards. */
export interface Task {
  readonly id: string
  readonly goal: string
  readonly timeLimitMs: number
  readonly messages: readonly { readonly afterMs: number; readonly text: string }[]
  readonly whenAsked: string | null
  readonly checks: readonly Check[]
  readonly folder: string | null
  readonly files: Readonly<Record<string, string>>
  readonly hidden: Readonly<Record<string, string>>
  readonly solution: Readonly<Record<string, string>>
}

/** A task set that cannot be run as it is written. */
export class TaskSetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskSetError'
  }
}

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isDirectory() ?? false
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() ?? false
}

/** Every file under `dir`, by its path from there with `/` between its parts. */
async function filesUnder(dir: string): Promise<Record<string, string>> {
  if (!(await isDirectory(dir))) {
    return {}
  }

  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const found: Record<string, string> = {}

  for (const entry of entries) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)

      found[relative(dir, path).split(sep).join('/')] = await readFile(path, 'utf8')
    }
  }

  return found
}

/** `text` read as a task file. Text that is not JSON at all is refused by name. */
function parseTaskFile(source: string, text: string) {
  try {
    return TaskFile.safeParse(JSON.parse(text))
  } catch {
    throw new TaskSetError(`${source} is not JSON`)
  }
}

/** The task `text` describes, with the files found beside it. */
function decodeTask(
  source: string,
  text: string,
  fallbackId: string,
  beside: Pick<Task, 'files' | 'hidden' | 'solution'>,
): Task {
  const parsed = parseTaskFile(source, text)

  if (!parsed.success) {
    throw new TaskSetError(`${source}: ${z.prettifyError(parsed.error)}`)
  }

  const task = parsed.data
  const id = task.id ?? fallbackId

  if (!TASK_ID.test(id)) {
    throw new TaskSetError(
      `${source}: "${id}" cannot be a task id (lowercase letters, digits and "-")`,
    )
  }

  const files = { ...beside.files, ...task.files }
  const hidden = { ...beside.hidden, ...task.hidden }
  const solution = { ...beside.solution, ...task.solution }

  for (const path of [files, hidden, solution].flatMap((each) => Object.keys(each))) {
    if (!RepoPath.safeParse(path).success) {
      throw new TaskSetError(`${source}: "${path}" is not a path inside the repository`)
    }
  }

  if (task.folder !== undefined && Object.keys(files).length > 0) {
    throw new TaskSetError(
      `${source}: a task that starts in a folder takes its files from the folder's repository, not from "files"`,
    )
  }

  return {
    id,
    goal: task.goal,
    timeLimitMs: Math.round(task.timeLimitMinutes * 60_000),
    messages: task.messages
      .map((message) => ({ afterMs: Math.round(message.afterSeconds * 1000), text: message.text }))
      .toSorted((a, b) => a.afterMs - b.afterMs),
    whenAsked: task.whenAsked,
    checks: task.checks,
    folder: task.folder ?? null,
    files,
    hidden,
    solution,
  }
}

/** A task kept as a directory: `task.json`, with `files/`, `hidden/` and `solution/` beside it. */
async function loadTaskDirectory(dir: string): Promise<Task> {
  const source = join(dir, 'task.json')

  return decodeTask(source, await readFile(source, 'utf8'), basename(dir), {
    files: await filesUnder(join(dir, 'files')),
    hidden: await filesUnder(join(dir, 'hidden')),
    solution: await filesUnder(join(dir, 'solution')),
  })
}

/** A task kept as one `.json` file, its files written inside it. */
async function loadTaskFile(file: string): Promise<Task> {
  return decodeTask(file, await readFile(file, 'utf8'), basename(file, '.json'), {
    files: {},
    hidden: {},
    solution: {},
  })
}

/**
 * The tasks at `path`: one task's directory, one task's `.json` file, or a directory holding
 * either of those, in name order. Anything else in the directory is left alone.
 */
export async function loadTasks(path: string): Promise<readonly Task[]> {
  if (await isFile(path)) {
    return [await loadTaskFile(path)]
  }

  if (!(await isDirectory(path))) {
    throw new TaskSetError(`there is no task set at ${path}`)
  }

  if (await isFile(join(path, 'task.json'))) {
    return [await loadTaskDirectory(path)]
  }

  const entries = (await readdir(path, { withFileTypes: true })).toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )

  const tasks: Task[] = []

  for (const entry of entries) {
    const at = join(path, entry.name)

    if (entry.isDirectory() && (await isFile(join(at, 'task.json')))) {
      tasks.push(await loadTaskDirectory(at))
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      tasks.push(await loadTaskFile(at))
    }
  }

  if (tasks.length === 0) {
    throw new TaskSetError(`${path} holds no task: a task is a directory with a task.json`)
  }

  const seen = new Set<string>()

  for (const task of tasks) {
    if (seen.has(task.id)) {
      throw new TaskSetError(`two tasks in ${path} are called "${task.id}"`)
    }

    seen.add(task.id)
  }

  return tasks
}

/** Whether the task's files are written into a scratch repository, so its goal is said second. */
export function isSeeded(task: Task): boolean {
  return Object.keys(task.files).length > 0
}
