import { setTimeout as sleep } from 'node:timers/promises'

import {
  DeploymentError,
  type Deployment,
  type Repository,
  type SessionEvent,
  type Standing,
} from './deployment'
import { measure, TURN_STARTS, type Measured } from './measure'
import { isSeeded, type Check, type Task } from './task'

/** Time, so a test can run an hour of waiting in a moment. */
export interface Clock {
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: async (ms) => {
    await sleep(ms)
  },
}

export interface RunSettings {
  /** The model the judged turns run on. Null: whatever the deployment gives a new session. */
  readonly model: string | null
  /** The folder sessions start in, by name or id, for tasks that name none. */
  readonly folder: string | null
  /** How often a working session is looked at. */
  readonly pollMs: number
  /** How long a session must stay quiet before it is taken to be done. */
  readonly settleMs: number
  /** How long a new session has to begin, and to get ready for a task's files. */
  readonly readyLimitMs: number
  readonly clock: Clock
}

export const DEFAULT_SETTINGS: RunSettings = {
  model: null,
  folder: null,
  pollMs: 2000,
  settleMs: 3000,
  readyLimitMs: 5 * 60_000,
  clock: systemClock,
}

/**
 * What a session is started on when its task brings files. The API has no way to put files in a
 * session's repository before its first turn, and refuses a write while agents work, so the
 * session is asked to bring its sandbox up and wait; the files go in once it is quiet, and the
 * task's goal is said second. Every team gets the same first message.
 */
export const HOLD =
  'Before anything else: run `pwd` once in the session worktree, so the sandbox is up, then reply with the single word ready. Do nothing else, and wait for my next message: it has the task.'

/**
 * Said once when the session answered the first message without bringing its worktree up, as a
 * lead does that hands the command to an agent with no shell.
 */
export const NUDGE =
  'The session worktree is not there yet. Run `pwd` in it with the shell now, yourself or through an agent that has the shell, then reply with the single word ready.'

/** The most questions a session is answered before it is taken as it stands. */
const MAX_ANSWERS = 5

export type Verdict = 'pass' | 'fail' | 'invalid'

export interface CheckResult {
  readonly name: string
  readonly passed: boolean
  /** What was found, when that says more than the name. */
  readonly detail: string | null
}

/** One session of an eval: one task, on one team, once. */
export interface RunRecord {
  readonly team: string
  readonly task: string
  /** 1 for the first time this team is given this task, 2 for the second, and so on. */
  readonly attempt: number
  /** The session, for looking at what happened. Null when none was started. */
  readonly sessionId: string | null
  /**
   * `invalid` is a run that says nothing about the team: a model call or the sandbox failed, or
   * the deployment did not do what was asked of it. It is never counted as a failure.
   */
  readonly verdict: Verdict
  /** Why the run is invalid, or why it failed without a check saying so. */
  readonly reason: string | null
  readonly checks: readonly CheckResult[]
  /** From the task being said to the session going quiet, or to its time limit. */
  readonly wallMs: number
  /** Null when no session got as far as the task. */
  readonly measured: Measured | null
}

/** This run cannot be judged. */
class Invalid extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Invalid'
  }
}

/** A session's log, read a piece at a time. */
function sessionLog(deployment: Deployment, sessionId: string) {
  const events: SessionEvent[] = []
  const lastSeq = () => events.at(-1)?.seq ?? 0

  return {
    events: (): readonly SessionEvent[] => events,
    lastSeq,
    refresh: async () => {
      const seen = lastSeq()

      events.push(...(await deployment.events(sessionId, seen)).filter((event) => event.seq > seen))
    },
  }
}

type SessionLog = ReturnType<typeof sessionLog>

interface Watched {
  readonly deployment: Deployment
  readonly sessionId: string
  readonly log: SessionLog
  readonly settings: RunSettings
}

/**
 * Waits for the session to take up what was sent after `afterSeq` and then stop working. It
 * answers `working` when `until` comes first. A session is only taken to have stopped once it
 * has stayed that way, with nothing new on its log, for the settle time: between one agent
 * finishing and the next being told, a session can look idle for a moment.
 */
async function settle(watched: Watched, afterSeq: number, until: number): Promise<Standing> {
  const { deployment, sessionId, log, settings } = watched
  const { clock } = settings

  for (;;) {
    await log.refresh()

    const took = log.events().some((event) => event.seq > afterSeq && TURN_STARTS.has(event.type))
    const { standing } = await deployment.session(sessionId)

    if (standing.state === 'failed') {
      return standing
    }

    if (took && standing.state !== 'working') {
      const seen = log.lastSeq()

      await clock.sleep(settings.settleMs)
      await log.refresh()

      const again = (await deployment.session(sessionId)).standing

      if (again.state !== 'working' && log.lastSeq() === seen) {
        return again
      }

      continue
    }

    const left = until - clock.now()

    if (left <= 0) {
      return { state: 'working' }
    }

    await clock.sleep(Math.min(settings.pollMs, left))
  }
}

/** Waits for the session to exist and say its team, and refuses one on another team. */
async function confirmTeam(watched: Watched, team: string): Promise<void> {
  const { deployment, sessionId, settings } = watched
  const deadline = settings.clock.now() + settings.readyLimitMs

  for (;;) {
    const reading = await deployment.session(sessionId)

    if (reading.team === team) {
      return
    }

    if (reading.team !== null) {
      await deployment.stop(sessionId).catch(() => undefined)

      throw new Invalid(
        `the deployment started the session on team "${reading.team}", not "${team}"`,
      )
    }

    if (settings.clock.now() >= deadline) {
      await deployment.stop(sessionId).catch(() => undefined)

      throw new Invalid('the session never said which team it runs on')
    }

    await settings.clock.sleep(settings.pollMs)
  }
}

function describe(standing: Standing): string {
  switch (standing.state) {
    case 'working':
      return 'it was still working'

    case 'quiet':
      return 'it was quiet'

    case 'asking':
      return `it was asking "${standing.title}"`

    case 'failed':
      return `it failed${standing.error === null ? '' : `: ${standing.error}`}`

    default: {
      const exhaustive: never = standing
      return exhaustive
    }
  }
}

async function firstRepository(watched: Watched): Promise<Repository> {
  const repository = (await watched.deployment.repositories(watched.sessionId))[0]

  if (repository === undefined) {
    throw new Invalid('the session has no repository in its workspace')
  }

  return repository
}

/**
 * Waits for a session started on `HOLD` to be quiet with its worktree up, asking once more if
 * its first answer left the worktree out.
 */
async function hold(watched: Watched): Promise<void> {
  const { deployment, sessionId, log, settings } = watched
  const { clock } = settings

  for (const again of [false, true]) {
    if (again) {
      await log.refresh()
      await deployment.say(sessionId, NUDGE)
    }

    const ready = await settle(
      watched,
      again ? log.lastSeq() : 0,
      clock.now() + settings.readyLimitMs,
    )

    if (ready.state !== 'quiet') {
      await deployment.stop(sessionId).catch(() => undefined)

      throw new Invalid(`the session did not get ready for the task's files: ${describe(ready)}`)
    }

    // A file written before the worktree is there makes a plain directory where it was to go,
    // and the session then never gets one: no git, no diff, no list of files.
    if ((await firstRepository(watched)).worktree) {
      return
    }
  }

  throw new Invalid("the session did not bring its worktree up for the task's files")
}

/**
 * Puts the task's files in the session's repository and commits them, so the agents start from a
 * clean tree as they would in a cloned repository. The commit is the sandbox's to make: where it
 * cannot run a command the files are left uncommitted, and the checks that need a shell will say
 * so themselves.
 *
 * It answers with every file the repository then holds: what the task starts from, and whatever
 * the deployment put there itself.
 */
async function seed(watched: Watched, task: Task): Promise<ReadonlySet<string>> {
  const { deployment, sessionId } = watched
  const { dir } = await firstRepository(watched)

  for (const [path, content] of Object.entries(task.files)) {
    await deployment.writeFile(sessionId, `${dir}/${path}`, content)
  }

  await deployment
    .exec(
      sessionId,
      'git add -A && git -c user.name=eval -c user.email=eval@example.invalid commit -q -m "Start of the task"',
      { dir, timeoutMs: 60_000 },
    )
    .catch(() => undefined)

  return new Set([...(await firstRepository(watched)).files, ...Object.keys(task.files)])
}

interface Worked {
  readonly standing: Standing
  readonly timedOut: boolean
}

/**
 * Sees the task through: sends the later messages when they are due (or as soon as the session
 * goes quiet, if that is sooner), answers what the session asks, and stops it at the time limit.
 */
async function work(watched: Watched, task: Task, saidAt: number, mark: number): Promise<Worked> {
  const { deployment, sessionId, log, settings } = watched
  const { clock } = settings
  const deadline = saidAt + task.timeLimitMs
  const later = [...task.messages]
  let after = mark
  let answers = 0

  for (;;) {
    const next = later[0]

    const standing = await settle(
      watched,
      after,
      next === undefined ? deadline : Math.min(deadline, saidAt + next.afterMs),
    )

    if (standing.state === 'failed') {
      return { standing, timedOut: false }
    }

    if (clock.now() >= deadline && standing.state === 'working') {
      await deployment.stop(sessionId).catch(() => undefined)

      return { standing, timedOut: true }
    }

    if (
      standing.state === 'asking' &&
      standing.kind === 'question' &&
      standing.approvalId !== null &&
      answers < MAX_ANSWERS
    ) {
      answers += 1
      await log.refresh()
      after = log.lastSeq()
      await deployment.answer(sessionId, standing.approvalId, task.whenAsked)
      continue
    }

    if (next !== undefined) {
      later.shift()
      await log.refresh()
      after = log.lastSeq()
      await deployment.say(sessionId, next.text)
      continue
    }

    return { standing, timedOut: false }
  }
}

function nameOf(check: Check): string {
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

interface Judged {
  readonly watched: Watched
  readonly task: Task
  readonly repository: Repository
  readonly measured: Measured
  /**
   * The files the repository held when the task was said, for a task that brought its own. Null
   * for a session started on its goal: there the deployment's own account of what changed since
   * the session began is the measure.
   */
  readonly baseline: ReadonlySet<string> | null
}

/** The files that are not as the task left them: edited, removed or new. */
async function touchedSince(judged: Judged, baseline: ReadonlySet<string>): Promise<string[]> {
  const { watched, task, repository } = judged
  const edited: string[] = []

  for (const [path, content] of Object.entries(task.files)) {
    const now = await watched.deployment.readFile(watched.sessionId, `${repository.dir}/${path}`)

    if (now !== content) {
      edited.push(path)
    }
  }

  return [
    ...edited,
    ...[...baseline].filter((path) => !(path in task.files) && !repository.files.includes(path)),
    ...repository.files.filter((path) => !baseline.has(path)),
  ]
}

/** A check that reads the repository or the log. Null for one that runs a command. */
async function judgeState(judged: Judged, check: Check): Promise<CheckResult | null> {
  const { watched, task, repository, measured, baseline } = judged
  const name = nameOf(check)

  const read = (path: string) =>
    watched.deployment.readFile(watched.sessionId, `${repository.dir}/${path}`)

  if ('run' in check) {
    return null
  }

  if ('exists' in check) {
    return { name, passed: (await read(check.exists)) !== null, detail: null }
  }

  if ('changed' in check) {
    return {
      name,
      passed:
        baseline === null
          ? repository.changed.includes(check.changed)
          : (await read(check.changed)) !== (task.files[check.changed] ?? null),
      detail: null,
    }
  }

  if ('unchanged' in check) {
    return {
      name,
      passed:
        baseline === null
          ? !repository.changed.includes(check.unchanged)
          : (await read(check.unchanged)) === (task.files[check.unchanged] ?? null),
      detail: null,
    }
  }

  if ('untouched' in check) {
    const touched = baseline === null ? repository.changed : await touchedSince(judged, baseline)

    return {
      name,
      passed: touched.length === 0,
      detail: touched.length === 0 ? null : `touched ${touched.slice(0, 5).join(', ')}`,
    }
  }

  if ('reply' in check) {
    return {
      name,
      passed: new RegExp(check.reply, 'i').test(measured.replies.join('\n')),
      detail: measured.replies.length === 0 ? 'the session said nothing to the person' : null,
    }
  }

  return { name, passed: measured.pullRequestProposed === check.pullRequest, detail: null }
}

/** The end of what a command printed, on one line, for a report. */
function tail(output: string): string {
  const flat = output.replaceAll(/\s+/g, ' ').trim()

  return flat.length > 240 ? `…${flat.slice(-240)}` : flat
}

/**
 * Judges the outcome. What the repository and the log say is read first, as the session left
 * them; only then are the task's hidden files written and the commands run.
 */
async function judge(
  watched: Watched,
  task: Task,
  measured: Measured,
  baseline: ReadonlySet<string> | null,
): Promise<CheckResult[]> {
  const { deployment, sessionId } = watched
  const repository = await firstRepository(watched)
  const judged: Judged = { watched, task, repository, measured, baseline }
  const results: (CheckResult | null)[] = []

  for (const check of task.checks) {
    results.push(await judgeState(judged, check))
  }

  if (results.every((result) => result !== null)) {
    return results.flatMap((result) => (result === null ? [] : [result]))
  }

  const { dir } = repository
  const probe = await deployment.exec(sessionId, 'true', { dir, timeoutMs: 60_000 })

  if (probe.exitCode !== 0) {
    throw new Invalid(`the sandbox could not run a command (exit ${probe.exitCode})`)
  }

  for (const [path, content] of Object.entries(task.hidden)) {
    await deployment.writeFile(sessionId, `${dir}/${path}`, content)
  }

  const final: CheckResult[] = []

  for (const [index, check] of task.checks.entries()) {
    const known = results[index] ?? null

    if (known !== null || !('run' in check)) {
      final.push(known ?? { name: nameOf(check), passed: false, detail: 'not judged' })
      continue
    }

    const ran = await deployment.exec(sessionId, check.run, {
      dir,
      timeoutMs: (check.timeoutSeconds ?? 300) * 1000,
    })

    final.push({
      name: nameOf(check),
      passed: ran.exitCode === 0,
      detail: ran.exitCode === 0 ? null : `exit ${ran.exitCode}: ${tail(ran.output)}`,
    })
  }

  return final
}

/** Why a session's log says the run cannot be judged, if it does. */
function unjudgeable(standing: Standing, measured: Measured): string | null {
  if (standing.state === 'failed') {
    return `the session failed${standing.error === null ? '' : `: ${standing.error}`}`
  }

  const failure = measured.failures[0]

  if (failure !== undefined) {
    return `an agent stopped on an error: ${failure}`
  }

  // A session whose every tool call failed was working in a sandbox that was not there.
  if (measured.toolCalls >= 3 && measured.toolErrors === measured.toolCalls) {
    return `every tool call failed: ${measured.firstToolError ?? 'no reason given'}`
  }

  return null
}

/**
 * From the first thing on the log after `afterSeq` (the task being said) to the last (the session
 * going quiet), by the deployment's clock: how long the team took, without the time the harness
 * then waited to be sure it had stopped. Null when the log has nothing to go by.
 */
function elapsed(events: readonly SessionEvent[], afterSeq: number): number | null {
  const judged = events.filter((event) => event.seq > afterSeq)
  const first = judged[0]
  const last = judged.at(-1)

  return first === undefined || last === undefined ? null : last.ts - first.ts
}

interface Progress {
  sessionId: string | null
  log: SessionLog | null
  mark: number
  saidAt: number | null
  /** How long the task took, once that is known. */
  wallMs: number | null
}

async function attemptTask(
  deployment: Deployment,
  task: Task,
  team: string,
  settings: RunSettings,
  progress: Progress,
): Promise<Pick<RunRecord, 'verdict' | 'reason' | 'checks'>> {
  const { clock } = settings
  const seeded = isSeeded(task)
  const folderId = await deployment.folder(task.folder ?? settings.folder)

  const sessionId = await deployment.start({
    team,
    goal: seeded ? HOLD : task.goal,
    folderId,
  })

  const log = sessionLog(deployment, sessionId)
  const watched: Watched = { deployment, sessionId, log, settings }
  let baseline: ReadonlySet<string> | null = null

  progress.sessionId = sessionId
  progress.log = log
  progress.saidAt = clock.now()

  // As early as it can be said: a session started on its goal may begin its first turn before this.
  if (settings.model !== null) {
    await deployment.setModel(sessionId, settings.model)
  }

  await confirmTeam(watched, team)

  if (seeded) {
    await hold(watched)

    baseline = await seed(watched, task)
    await log.refresh()

    progress.mark = log.lastSeq()
    progress.saidAt = clock.now()
    await deployment.say(sessionId, task.goal)
  }

  const worked = await work(watched, task, progress.saidAt, progress.mark)

  await log.refresh()

  const measured = measure(log.events(), progress.mark)

  progress.wallMs = worked.timedOut
    ? clock.now() - progress.saidAt
    : (elapsed(log.events(), progress.mark) ?? clock.now() - progress.saidAt)

  const broken = unjudgeable(worked.standing, measured)

  if (broken !== null) {
    throw new Invalid(broken)
  }

  if (worked.timedOut) {
    return {
      verdict: 'fail',
      reason: `still working after ${Math.round(task.timeLimitMs / 60_000)} minutes`,
      checks: [],
    }
  }

  const checks = await judge(watched, task, measured, baseline)

  return {
    verdict: checks.every((check) => check.passed) ? 'pass' : 'fail',
    reason: null,
    checks,
  }
}

/**
 * Gives one team one task and judges what came of it. It never throws for something the
 * deployment or a model did: that is an `invalid` record, with the reason.
 */
export async function runTask(
  deployment: Deployment,
  run: { readonly task: Task; readonly team: string; readonly attempt: number },
  settings: RunSettings,
): Promise<RunRecord> {
  const { clock } = settings
  const startedAt = clock.now()
  const progress: Progress = { sessionId: null, log: null, mark: 0, saidAt: null, wallMs: null }

  const record = (outcome: Pick<RunRecord, 'verdict' | 'reason' | 'checks'>): RunRecord => ({
    team: run.team,
    task: run.task.id,
    attempt: run.attempt,
    sessionId: progress.sessionId,
    ...outcome,
    wallMs: progress.wallMs ?? clock.now() - (progress.saidAt ?? startedAt),
    measured: progress.log === null ? null : measure(progress.log.events(), progress.mark),
  })

  try {
    return record(await attemptTask(deployment, run.task, run.team, settings, progress))
  } catch (cause) {
    if (cause instanceof Invalid || cause instanceof DeploymentError) {
      // Whatever it was doing is not going to be judged, so it should not go on spending.
      if (progress.sessionId !== null) {
        await deployment.stop(progress.sessionId).catch(() => undefined)
      }

      return record({ verdict: 'invalid', reason: cause.message, checks: [] })
    }

    throw cause
  }
}
