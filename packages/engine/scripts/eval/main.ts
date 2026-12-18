/**
 * Gives the same coding tasks to two or more teams of agents on a running Shuttle deployment and
 * prints which team did better. See `docs/evals.md`.
 *
 *   bun packages/engine/scripts/eval/main.ts --dry-run
 *   bun packages/engine/scripts/eval/main.ts --url http://127.0.0.1:5180 \
 *     --teams conducted,solo --model <model id> --max-sessions 14
 *
 * Every session it starts is a real one, on real models: nothing starts without `--max-sessions`.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { z } from 'zod'

import { DeploymentError, type Deployment } from './deployment'
import { EvalRefused, planRuns, refuseOverCeiling, runPlan, type PlannedRun } from './harness'
import { httpDeployment } from './http'
import { proveTask } from './prove'
import { report } from './report'
import { DEFAULT_SETTINGS, type RunRecord } from './run'
import { isSeeded, loadTasks, TaskSetError, type Task } from './task'

/** The tasks that ship with the harness. */
const DEFAULT_TASKS = join(import.meta.dir, 'tasks')

const Count = z.coerce.number().int().positive()

/** The command line, as typed. */
const Flags = z.object({
  url: z.string().optional(),
  teams: z.string().default('conducted,solo'),
  tasks: z.string().default(DEFAULT_TASKS),
  task: z.array(z.string()).default([]),
  repeat: Count.default(1),
  'max-sessions': Count.optional(),
  model: z.string().min(1).optional(),
  folder: z.string().min(1).optional(),
  concurrency: Count.max(16).default(2),
  out: z.string().optional(),
  'dry-run': z.boolean().default(false),
  prove: z.boolean().default(false),
})

type Flags = z.infer<typeof Flags>

/** What the environment says about where the deployment is and who is asking. */
interface Environment {
  readonly url: string | undefined
  readonly cookie: string | undefined
  readonly authorization: string | undefined
  readonly email: string | undefined
  readonly password: string | undefined
}

function readFlags(argv: readonly string[]): Flags {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      url: { type: 'string' },
      teams: { type: 'string' },
      tasks: { type: 'string' },
      task: { type: 'string', multiple: true },
      repeat: { type: 'string' },
      'max-sessions': { type: 'string' },
      model: { type: 'string' },
      folder: { type: 'string' },
      concurrency: { type: 'string' },
      out: { type: 'string' },
      'dry-run': { type: 'boolean' },
      prove: { type: 'boolean' },
    },
  })

  const flags = Flags.safeParse(values)

  if (!flags.success) {
    throw new EvalRefused(z.prettifyError(flags.error))
  }

  return flags.data
}

function minutes(ms: number): string {
  const total = Math.ceil(ms / 60_000)

  return total >= 60 ? `${Math.floor(total / 60)}h ${total % 60}m` : `${total}m`
}

/** What the eval would do, for a person to read before anything is started. */
function describePlan(
  flags: Flags,
  environment: Environment,
  tasks: readonly Task[],
  plan: readonly PlannedRun[],
): string {
  const teams = [...new Set(plan.map((run) => run.team))]
  const ceiling = flags['max-sessions']
  const longest = plan.reduce((sum, run) => sum + run.task.timeLimitMs, 0) / flags.concurrency
  const width = Math.max(...tasks.map((task) => task.id.length), 'task'.length)

  const rows = tasks.map(
    (task) =>
      `  ${task.id.padEnd(width)}  ${minutes(task.timeLimitMs).padEnd(6)}  ${(isSeeded(task)
        ? 'after its files'
        : task.folder === null
          ? 'on its goal'
          : `in "${task.folder}"`
      ).padEnd(16)}  ${task.messages.length} later, ${task.checks.length} checks`,
  )

  return [
    'Eval plan',
    `  deployment  ${flags.url ?? environment.url ?? 'not named (--url)'}`,
    `  teams       ${teams.join(', ')}`,
    `  tasks       ${tasks.length} from ${flags.tasks}`,
    `  repeat      ${flags.repeat}`,
    `  sessions    ${plan.length}${ceiling === undefined ? ' (no --max-sessions: nothing can start without one)' : ` (ceiling ${ceiling})`}`,
    `  model       ${flags.model ?? 'not named: a run needs --model unless the deployment says which of its models is cheapest'}`,
    `  at once     ${flags.concurrency}`,
    `  time        up to ${minutes(longest)} if every session uses its whole limit`,
    '',
    `  ${'task'.padEnd(width)}  ${'limit'.padEnd(6)}  ${'starts'.padEnd(16)}  messages and checks`,
    ...rows,
  ].join('\n')
}

const noTrailingSlash = (url: string) => url.replace(/\/+$/, '')

/** Signs in with an email and password and answers with the cookies the deployment set. */
async function signIn(baseUrl: string, email: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: new URL(baseUrl).origin },
    body: JSON.stringify({ email, password }),
  })

  const cookies = response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .filter((cookie) => cookie !== '')

  if (!response.ok || cookies.length === 0) {
    throw new EvalRefused(
      `the deployment did not sign ${email} in (it answered ${response.status})`,
    )
  }

  return cookies.join('; ')
}

/** The headers that say who is asking: a cookie or a token as given, or a sign-in made now. */
async function credentials(
  baseUrl: string,
  environment: Environment,
): Promise<Readonly<Record<string, string>>> {
  const { origin } = new URL(baseUrl)

  if (environment.authorization !== undefined) {
    return { origin, authorization: environment.authorization }
  }

  if (environment.cookie !== undefined) {
    return { origin, cookie: environment.cookie }
  }

  if (environment.email !== undefined && environment.password !== undefined) {
    return { origin, cookie: await signIn(baseUrl, environment.email, environment.password) }
  }

  throw new EvalRefused(
    'no sign-in: set SHUTTLE_EVAL_COOKIE, SHUTTLE_EVAL_AUTHORIZATION, or SHUTTLE_EVAL_EMAIL and SHUTTLE_EVAL_PASSWORD',
  )
}

function line(record: RunRecord, done: number, total: number): string {
  const spent =
    record.measured === null
      ? ''
      : ` (${record.measured.turns} turns, ${Math.round(record.wallMs / 1000)}s)`

  const why = record.verdict === 'pass' || record.reason === null ? '' : `: ${record.reason}`

  return `[${done}/${total}] ${record.team} / ${record.task} #${record.attempt}: ${record.verdict}${spent}${why} ${record.sessionId ?? ''}`
}

async function modelFor(flags: Flags, deployment: Deployment): Promise<string> {
  const model = flags.model ?? (await deployment.cheapestModel())

  if (model === null) {
    throw new EvalRefused(
      'no model: this deployment does not say what its models cost, so name one with --model',
    )
  }

  return model
}

/**
 * Says of each task whether its checks can tell done from not done, going by its own solution.
 * Refuses the set when one of them cannot.
 */
async function prove(tasks: readonly Task[]): Promise<void> {
  const width = Math.max(...tasks.map((task) => task.id.length))
  let unsound = 0

  for (const task of tasks) {
    const solved = Object.keys(task.solution).length > 0
    const problems = solved ? await proveTask(task) : []

    unsound += problems.length === 0 ? 0 : 1

    console.log(
      `${task.id.padEnd(width)}  ${solved ? (problems.length === 0 ? 'sound' : problems.join('; ')) : 'not proved: it has no solution'}`,
    )
  }

  if (unsound > 0) {
    throw new EvalRefused(`${unsound} of ${tasks.length} tasks would judge a session wrongly`)
  }
}

async function main(argv: readonly string[], environment: Environment): Promise<void> {
  const flags = readFlags(argv)
  const all = await loadTasks(flags.tasks)

  const tasks = flags.task.length === 0 ? all : all.filter((task) => flags.task.includes(task.id))

  const teams = flags.teams
    .split(',')
    .map((team) => team.trim())
    .filter((team) => team !== '')

  if (tasks.length === 0 || teams.length === 0) {
    throw new EvalRefused('an eval needs at least one task and one team')
  }

  if (flags.prove) {
    return prove(tasks)
  }

  const plan = planRuns(teams, tasks, flags.repeat)

  console.log(describePlan(flags, environment, tasks, plan))

  if (flags['dry-run']) {
    console.log('\nDry run: nothing was started.')

    return
  }

  const url = flags.url ?? environment.url
  const maxSessions = flags['max-sessions']

  if (url === undefined) {
    throw new EvalRefused('no deployment: say where its web app is served with --url')
  }

  if (maxSessions === undefined) {
    throw new EvalRefused(
      'every session costs real model calls: say how many may start with --max-sessions',
    )
  }

  // Before the deployment hears anything at all, the sign-in included.
  refuseOverCeiling(plan, maxSessions)

  const baseUrl = noTrailingSlash(url)

  const deployment = httpDeployment({
    baseUrl,
    headers: await credentials(baseUrl, environment),
  })

  const model = await modelFor(flags, deployment)
  let done = 0

  console.log(`\nStarting ${plan.length} sessions on ${model}.\n`)

  const result = await runPlan(deployment, plan, {
    limits: { maxSessions, concurrency: flags.concurrency, maxInvalidInARow: 3 },
    settings: { ...DEFAULT_SETTINGS, model, folder: flags.folder ?? null },
    onRecord: (record) => {
      done += 1
      console.log(line(record, done, plan.length))
    },
  })

  if (flags.out !== undefined) {
    await writeFile(flags.out, `${JSON.stringify({ model, teams, ...result }, null, 2)}\n`)
  }

  console.log(`\n${report(teams, result)}`)
}

try {
  await main(Bun.argv.slice(2), {
    url: Bun.env.SHUTTLE_EVAL_URL,
    cookie: Bun.env.SHUTTLE_EVAL_COOKIE,
    authorization: Bun.env.SHUTTLE_EVAL_AUTHORIZATION,
    email: Bun.env.SHUTTLE_EVAL_EMAIL,
    password: Bun.env.SHUTTLE_EVAL_PASSWORD,
  })
} catch (cause) {
  if (
    cause instanceof EvalRefused ||
    cause instanceof TaskSetError ||
    cause instanceof DeploymentError
  ) {
    console.error(cause.message)
    // oxlint-disable-next-line typescript/no-unsafe-call, typescript/no-unsafe-member-access -- SAFETY: this package is checked with a Worker's types, which declare `process` as any; the script runs under Bun, where `process.exit` takes an exit code.
    process.exit(1)
  }

  throw cause
}
