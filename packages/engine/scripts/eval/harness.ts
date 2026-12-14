import type { Deployment } from './deployment'
import { runTask, type RunRecord, type RunSettings } from './run'
import type { Task } from './task'

/** One session an eval means to start. */
export interface PlannedRun {
  readonly team: string
  readonly task: Task
  readonly attempt: number
}

/**
 * Every session of an eval, in the order they start: each repeat gives every task to every team
 * before the next repeat begins, so a deployment that gets slower or faster over the hours does
 * so for all teams alike.
 */
export function planRuns(
  teams: readonly string[],
  tasks: readonly Task[],
  repeat: number,
): readonly PlannedRun[] {
  return Array.from({ length: repeat }, (_, index) => index + 1).flatMap((attempt) =>
    tasks.flatMap((task) => teams.map((team) => ({ team, task, attempt }))),
  )
}

/** The eval was not started, and why. */
export class EvalRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvalRefused'
  }
}

export interface EvalLimits {
  /** The most sessions the eval may start. A plan that needs more is refused whole. */
  readonly maxSessions: number
  /** How many sessions run at once. */
  readonly concurrency: number
  /**
   * How many runs in a row may be invalid before the rest are not started: a deployment whose
   * sandbox or model is down would otherwise be paid for a session at a time.
   */
  readonly maxInvalidInARow: number
}

export interface EvalResult {
  readonly records: readonly RunRecord[]
  /** The runs that were planned and never started, because the eval gave up. */
  readonly skipped: readonly PlannedRun[]
  /** Why it gave up, when it did. */
  readonly gaveUp: string | null
}

/** Refuses a plan that would start more sessions than the ceiling allows. */
export function refuseOverCeiling(plan: readonly PlannedRun[], maxSessions: number): void {
  if (plan.length > maxSessions) {
    throw new EvalRefused(
      `the plan starts ${plan.length} sessions and --max-sessions allows ${maxSessions}: nothing was started`,
    )
  }
}

/**
 * Refuses a plan before any session is started: one over the ceiling, or one that names a team
 * the deployment says it does not offer.
 */
export async function admitPlan(
  deployment: Deployment,
  plan: readonly PlannedRun[],
  limits: Pick<EvalLimits, 'maxSessions'>,
): Promise<void> {
  refuseOverCeiling(plan, limits.maxSessions)

  const offered = await deployment.offeredTeams()
  const asked = [...new Set(plan.map((run) => run.team))]
  const missing = offered === null ? [] : asked.filter((team) => !offered.includes(team))

  if (offered !== null && missing.length > 0) {
    throw new EvalRefused(
      `the deployment does not offer ${missing.map((team) => `"${team}"`).join(' or ')} (it offers ${offered.join(', ')}): nothing was started`,
    )
  }
}

/**
 * Runs the plan and answers with a record per session, in the plan's order. `onRecord` hears of
 * each as it finishes.
 */
export async function runPlan(
  deployment: Deployment,
  plan: readonly PlannedRun[],
  options: {
    readonly limits: EvalLimits
    readonly settings: RunSettings
    readonly onRecord?: (record: RunRecord) => void
  },
): Promise<EvalResult> {
  const { limits, settings } = options

  await admitPlan(deployment, plan, limits)

  const records = new Map<number, RunRecord>()
  let next = 0
  let invalidInARow = 0
  let gaveUp: string | null = null

  const worker = async () => {
    for (;;) {
      const index = next
      const run = plan[index]

      if (run === undefined || gaveUp !== null) {
        return
      }

      next += 1

      const record = await runTask(deployment, run, settings)

      records.set(index, record)
      options.onRecord?.(record)
      invalidInARow = record.verdict === 'invalid' ? invalidInARow + 1 : 0

      if (invalidInARow >= limits.maxInvalidInARow) {
        gaveUp = `${invalidInARow} runs in a row could not be judged (the last: ${record.reason ?? 'no reason given'})`
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, limits.concurrency) }, () => worker()))

  return {
    records: plan.flatMap((_, index) => {
      const record = records.get(index)

      return record === undefined ? [] : [record]
    }),
    skipped: plan.filter((_, index) => !records.has(index)),
    gaveUp,
  }
}
