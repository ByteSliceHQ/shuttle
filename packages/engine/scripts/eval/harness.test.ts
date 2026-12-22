import { describe, expect, test } from 'bun:test'

import { EvalRefused, planRuns, runPlan, type EvalLimits } from './harness'
import { passRate, report, tally } from './report'
import { HOLD, NUDGE, runTask } from './run'
import type { Task } from './task'
import {
  fakeDeployment,
  testSettings,
  virtualClock,
  type FakeOptions,
  type FakeSession,
  type Script,
  type Turn,
} from './testing'

const LIMITS: EvalLimits = { maxSessions: 100, concurrency: 1, maxInvalidInARow: 3 }

const FIXED = 'export const answer = 42\n'
const BROKEN = 'export const answer = 41\n'

function task(over: Partial<Task> & Pick<Task, 'id'>): Task {
  return {
    goal: 'Make the answer 42.',
    timeLimitMs: 10 * 60_000,
    messages: [],
    whenAsked: null,
    checks: [{ run: 'node --test', name: 'the tests pass' }],
    folder: null,
    files: { 'src/answer.js': BROKEN },
    hidden: {},
    solution: {},
    ...over,
  }
}

/** A team that gets ready when held, and otherwise does what `then` says. */
function team(then: (said: string, session: FakeSession) => Turn): Script {
  return (said, session) => (said === HOLD ? { reply: 'ready' } : then(said, session))
}

const fixes = team(() => ({ edits: { 'src/answer.js': FIXED }, reply: 'Fixed.' }))

/** The tests pass when the answer has been fixed. */
const testsRun: FakeOptions['exec'] = (command, session) =>
  command.startsWith('node --test') && session.files.get('src/answer.js') !== FIXED
    ? { exitCode: 1, output: 'not ok 1 - the answer is 42' }
    : { exitCode: 0, output: '' }

describe('an eval', () => {
  test('says which team did better, task by task', async () => {
    const clock = virtualClock()
    const slow = { helpers: 3, takesMs: 90_000, tokens: { input: 40_000, output: 2000 } }

    const deployment = fakeDeployment({
      clock,
      exec: testsRun,
      teams: {
        conducted: team((_said, session) =>
          session.id === 'run_1'
            ? { ...slow, reply: 'It looks fine to me.' }
            : { ...slow, edits: { 'src/answer.js': FIXED } },
        ),
        solo: team(() => ({
          edits: { 'src/answer.js': FIXED },
          takesMs: 30_000,
          tokens: { input: 12_000, output: 800 },
        })),
      },
    })

    const teams = ['conducted', 'solo']
    const plan = planRuns(teams, [task({ id: 'fix-answer' }), task({ id: 'fix-again' })], 1)

    const result = await runPlan(deployment, plan, {
      limits: LIMITS,
      settings: testSettings(clock),
    })

    expect(
      result.records.map((record) => `${record.team}/${record.task}:${record.verdict}`),
    ).toEqual([
      'conducted/fix-answer:fail',
      'solo/fix-answer:pass',
      'conducted/fix-again:pass',
      'solo/fix-again:pass',
    ])

    const text = report(teams, result)

    expect(text).toContain("solo passed more: 2/2 (100%) against conducted's 1/2 (50%).")
    expect(text).toContain('With 2 judged runs a team, a run or two is noise.')

    expect(text).toContain(
      [
        'task           conducted   solo',
        'fix-answer     0/1 (0%)    1/1 (100%)',
        'fix-again      1/1 (100%)  1/1 (100%)',
        'all tasks      1/2 (50%)   2/2 (100%)',
        'checks passed  1/2 (50%)   2/2 (100%)',
        'invalid runs   0           0',
      ].join('\n'),
    )

    expect(text).toContain(
      [
        'per judged run (median)  conducted     solo',
        'model turns              1             1',
        'input tokens             40k           12k',
        '  from the cache         not recorded  not recorded',
        'output tokens            2000          800',
        '  spent thinking         not recorded  not recorded',
        'tool calls               1             1',
        '  replies with several   0             0',
        'agents under the lead    3             0',
        'time                     1m 30s        30s',
      ].join('\n'),
    )

    expect(text).toContain(
      'conducted / fix-answer #1 (run_1): the tests pass (exit 1: not ok 1 - the answer is 42)',
    )
  })

  test('runs every team through the same steps, each repeat in turn', () => {
    const plan = planRuns(['a', 'b'], [task({ id: 'one' }), task({ id: 'two' })], 2)

    expect(plan.map((run) => `${run.attempt}:${run.task.id}:${run.team}`)).toEqual([
      '1:one:a',
      '1:one:b',
      '1:two:a',
      '1:two:b',
      '2:one:a',
      '2:one:b',
      '2:two:a',
      '2:two:b',
    ])
  })
})

describe('a run that could not be judged', () => {
  test('is invalid, listed apart, and never counted as a failure', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      exec: testsRun,
      teams: {
        // Its model call fails on the first repeat and it does no good on the second.
        conducted: team((_said, session) =>
          session.id === 'run_1' ? { modelError: 'provider returned 529' } : { reply: 'Done.' },
        ),
        solo: fixes,
      },
    })

    const teams = ['conducted', 'solo']
    const plan = planRuns(teams, [task({ id: 'fix-answer' })], 2)

    const result = await runPlan(deployment, plan, {
      limits: LIMITS,
      settings: testSettings(clock),
    })

    const conducted = result.records.filter((record) => record.team === 'conducted')

    expect(conducted.map((record) => record.verdict)).toEqual(['invalid', 'fail'])
    expect(conducted[0]?.reason).toBe('an agent stopped on an error: provider returned 529')
    expect(conducted[0]?.checks).toEqual([])

    // One judged run, which failed: the invalid one is in neither the passes nor the total.
    expect(tally(conducted)).toEqual({ passed: 0, judged: 1, invalid: 1 })
    expect(passRate(tally(conducted))).toBe(0)

    const text = report(teams, result)

    expect(text).toContain('fix-answer     0/1 (0%)   2/2 (100%)')
    expect(text).toContain('invalid runs   1          0')

    expect(text).toContain(
      [
        'Invalid (a model call, the sandbox or the deployment failed; not counted):',
        '  conducted / fix-answer #1 (run_1): an agent stopped on an error: provider returned 529',
      ].join('\n'),
    )

    expect(text).toContain(
      ['Failed:', '  conducted / fix-answer #2 (run_3): the tests pass'].join('\n'),
    )
  })

  test('is what a sandbox that cannot run a command makes of a run', async () => {
    const clock = virtualClock()
    const deployment = fakeDeployment({ clock, sandboxDown: true, teams: { solo: fixes } })

    const record = await runTask(
      deployment,
      { task: task({ id: 'fix-answer' }), team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    expect(record.verdict).toBe('invalid')
    expect(record.reason).toBe('the sandbox terminal could not be opened')
    expect(record.sessionId).toBe('run_1')
  })

  test('is what a session that fails makes of a run', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      teams: { solo: team(() => ({ sessionError: 'the workflow crashed' })) },
    })

    const record = await runTask(
      deployment,
      { task: task({ id: 'fix-answer' }), team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    expect(record.verdict).toBe('invalid')
    expect(record.reason).toBe('the session failed: the workflow crashed')
  })

  test('is what a deployment that starts another team makes of a run', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      listsTeams: false,
      ignoresTeam: 'conducted',
      teams: { conducted: fixes },
    })

    const record = await runTask(
      deployment,
      { task: task({ id: 'fix-answer' }), team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    expect(record.verdict).toBe('invalid')
    expect(record.reason).toBe('the deployment started the session on team "conducted", not "solo"')
    expect(deployment.sessions[0]?.stopped).toBe(true)
  })

  test('is not what running out of time is: that is a failure', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      teams: { solo: team(() => ({ hangs: true })) },
    })

    const record = await runTask(
      deployment,
      { task: task({ id: 'fix-answer', timeLimitMs: 5 * 60_000 }), team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    expect(record.verdict).toBe('fail')
    expect(record.reason).toBe('still working after 5 minutes')
    expect(record.wallMs).toBe(5 * 60_000)
    expect(deployment.sessions[0]?.stopped).toBe(true)
  })

  test('stops the eval when it keeps happening', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      teams: { solo: team(() => ({ modelError: 'no credit left' })) },
    })

    const plan = planRuns(['solo'], [task({ id: 'fix-answer' })], 6)

    const result = await runPlan(deployment, plan, {
      limits: LIMITS,
      settings: testSettings(clock),
    })

    expect(deployment.sessions).toHaveLength(3)
    expect(result.records).toHaveLength(3)
    expect(result.skipped).toHaveLength(3)

    expect(report(['solo'], result)).toContain(
      'Stopped early: 3 runs in a row could not be judged (the last: an agent stopped on an error: no credit left). 3 planned runs were never started.',
    )
  })
})

describe('the session ceiling', () => {
  test('refuses a plan that is over it before any session starts', async () => {
    const clock = virtualClock()
    const deployment = fakeDeployment({ clock, teams: { conducted: fixes, solo: fixes } })
    const plan = planRuns(['conducted', 'solo'], [task({ id: 'fix-answer' })], 2)

    const refused = runPlan(deployment, plan, {
      limits: { ...LIMITS, maxSessions: 3 },
      settings: testSettings(clock),
    })

    expect(refused).rejects.toThrow(EvalRefused)

    expect(refused).rejects.toThrow(
      'the plan starts 4 sessions and --max-sessions allows 3: nothing was started',
    )

    await refused.catch(() => undefined)
    expect(deployment.sessions).toHaveLength(0)
  })

  test('lets a plan at the ceiling run, and starts no more than it planned', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      exec: testsRun,
      teams: { conducted: fixes, solo: fixes },
    })

    const plan = planRuns(['conducted', 'solo'], [task({ id: 'fix-answer' })], 2)

    const result = await runPlan(deployment, plan, {
      limits: { ...LIMITS, maxSessions: 4, concurrency: 3 },
      settings: testSettings(clock),
    })

    expect(deployment.sessions).toHaveLength(4)
    expect(result.records.map((record) => record.verdict)).toEqual(['pass', 'pass', 'pass', 'pass'])
  })

  test('refuses a team the deployment does not offer before any session starts', async () => {
    const clock = virtualClock()
    const deployment = fakeDeployment({ clock, teams: { conducted: fixes } })
    const plan = planRuns(['conducted', 'solo'], [task({ id: 'fix-answer' })], 1)

    const refused = runPlan(deployment, plan, { limits: LIMITS, settings: testSettings(clock) })

    expect(refused).rejects.toThrow(
      'the deployment does not offer "solo" (it offers conducted): nothing was started',
    )

    await refused.catch(() => undefined)
    expect(deployment.sessions).toHaveLength(0)
  })
})

describe('a message sent mid-session', () => {
  const correction = 'Put it in src/other.js instead.'

  const corrected = task({
    id: 'corrected',
    messages: [{ afterMs: 20_000, text: correction }],
    checks: [{ exists: 'src/other.js' }, { unchanged: 'src/answer.js' }],
  })

  test('reaches a session that is still working, when its delay is up', async () => {
    const clock = virtualClock()
    const firstPlan: Turn = { edits: { 'src/answer.js': FIXED }, takesMs: 60_000 }
    const asCorrected: Turn = { edits: { 'src/other.js': FIXED }, takesMs: 15_000 }

    const deployment = fakeDeployment({
      clock,
      teams: {
        // The first plan takes a minute; the correction arrives a third of the way in.
        solo: team((said) => (said === correction ? asCorrected : firstPlan)),
      },
    })

    const record = await runTask(
      deployment,
      { task: corrected, team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    const session = deployment.sessions[0]
    const said = session?.events.filter((event) => event.type === 'shuttle.user.said') ?? []

    expect(session?.heard).toEqual([HOLD, corrected.goal, correction])
    expect((said[2]?.ts ?? 0) - (said[1]?.ts ?? 0)).toBe(20_000)
    expect(record.verdict).toBe('pass')
    expect(record.measured?.turns).toBe(2)
    expect(record.wallMs).toBe(35_000)
  })

  test('is sent as soon as the session goes quiet, if that is sooner', async () => {
    const clock = virtualClock()
    const quickPlan: Turn = { edits: { 'src/answer.js': FIXED }, takesMs: 1000 }

    const undone: Turn = {
      edits: { 'src/other.js': FIXED, 'src/answer.js': BROKEN },
      takesMs: 1000,
    }

    const deployment = fakeDeployment({
      clock,
      teams: {
        solo: team((said) => (said === correction ? undone : quickPlan)),
      },
    })

    const record = await runTask(
      deployment,
      { task: corrected, team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    expect(deployment.sessions[0]?.heard).toEqual([HOLD, corrected.goal, correction])
    expect(record.verdict).toBe('pass')
    expect(record.wallMs).toBeLessThan(20_000)
  })

  test('is not judged until it has been answered', async () => {
    const clock = virtualClock()

    // A team that ignores the correction fails the task, however well it did the first plan.
    const deployment = fakeDeployment({
      clock,
      teams: { solo: team(() => ({ edits: { 'src/answer.js': FIXED }, takesMs: 1000 })) },
    })

    const record = await runTask(
      deployment,
      { task: corrected, team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    expect(record.verdict).toBe('fail')

    expect(record.checks.map((check) => `${check.name}: ${check.passed}`)).toEqual([
      'src/other.js exists: false',
      'src/answer.js unchanged: false',
    ])
  })
})

describe('a session', () => {
  test('gets its files before its goal, and its model before the turns that are judged', async () => {
    const clock = virtualClock()
    const deployment = fakeDeployment({ clock, exec: testsRun, teams: { solo: fixes } })

    const record = await runTask(
      deployment,
      { task: task({ id: 'fix-answer' }), team: 'solo', attempt: 1 },
      testSettings(clock, { model: 'cheap/model' }),
    )

    const session = deployment.sessions[0]

    expect(session?.heard).toEqual([HOLD, 'Make the answer 42.'])
    expect(session?.turnModels).toEqual([null, 'cheap/model'])
    expect(session?.commands[0]).toStartWith('git add -A && git ')
    expect(record.verdict).toBe('pass')
    // The turn that got the sandbox ready is not the team's work.
    expect(record.measured?.turns).toBe(1)
    expect(record.measured?.models).toEqual(['cheap/model'])
  })

  test('that answers ready without its worktree is asked once more before its files go in', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      exec: testsRun,
      // The worktree is there once the session has been asked a second time.
      worktree: (session) => session.heard.includes(NUDGE),
      teams: {
        solo: (said, session) =>
          said === HOLD || said === NUDGE ? { reply: 'ready' } : fixes(said, session),
      },
    })

    const record = await runTask(
      deployment,
      { task: task({ id: 'fix-answer' }), team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    expect(deployment.sessions[0]?.heard).toEqual([HOLD, NUDGE, 'Make the answer 42.'])
    expect(record.verdict).toBe('pass')
    // Neither turn that got the sandbox ready is the team's work.
    expect(record.measured?.turns).toBe(1)
  })

  test('that never brings its worktree up is invalid, and gets no files', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      worktree: () => false,
      teams: { solo: () => ({ reply: 'ready' }) },
    })

    const record = await runTask(
      deployment,
      { task: task({ id: 'fix-answer' }), team: 'solo', attempt: 1 },
      testSettings(clock),
    )

    const session = deployment.sessions[0]

    expect(record.verdict).toBe('invalid')
    expect(record.reason).toBe("the session did not bring its worktree up for the task's files")
    expect(session?.heard).toEqual([HOLD, NUDGE])
    expect(session?.files.has('src/answer.js')).toBe(false)
  })

  test('with no files starts on its goal, as a person’s would', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      teams: { solo: () => ({ edits: { 'src/new.js': FIXED } }) },
    })

    const record = await runTask(
      deployment,
      {
        task: task({
          id: 'greenfield',
          files: {},
          checks: [{ exists: 'src/new.js' }, { changed: 'src/new.js' }, { unchanged: 'README.md' }],
        }),
        team: 'solo',
        attempt: 1,
      },
      testSettings(clock),
    )

    expect(deployment.sessions[0]?.heard).toEqual(['Make the answer 42.'])
    expect(record.verdict).toBe('pass')
  })

  test('that asks is answered with what the task says, and judged after', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      exec: testsRun,
      teams: {
        solo: team((said) =>
          said === 'The answer, not the question.'
            ? { edits: { 'src/answer.js': FIXED } }
            : { asks: 'Which one do you mean?' },
        ),
      },
    })

    const record = await runTask(
      deployment,
      {
        task: task({ id: 'ambiguous', whenAsked: 'The answer, not the question.' }),
        team: 'solo',
        attempt: 1,
      },
      testSettings(clock),
    )

    expect(deployment.sessions[0]?.heard.at(-1)).toBe('The answer, not the question.')
    expect(record.verdict).toBe('pass')
    expect(record.measured?.turns).toBe(2)
  })

  test('is judged on what it said, and on having changed nothing', async () => {
    const clock = virtualClock()

    const asked = task({
      id: 'question',
      goal: 'How many?',
      checks: [{ reply: '\\b(4|four)\\b' }, { untouched: true }, { pullRequest: false }],
      // Written only once the file checks have been judged, so it does not count as a change.
      hidden: { 'checks/extra.test.js': 'ok\n' },
    })

    const answers = (turn: Turn) => {
      const deployment = fakeDeployment({ clock, teams: { solo: team(() => turn) } })

      return runTask(deployment, { task: asked, team: 'solo', attempt: 1 }, testSettings(clock))
    }

    expect((await answers({ reply: 'Four requests in all.' })).verdict).toBe('pass')
    expect((await answers({ reply: 'Three.' })).verdict).toBe('fail')

    const meddled = await answers({ reply: 'Four.', edits: { 'src/notes.md': 'four\n' } })

    expect(meddled.checks.find((check) => !check.passed)).toEqual({
      name: 'nothing changed',
      passed: false,
      detail: 'touched src/notes.md',
    })

    const proposed = await answers({ reply: 'Four.', proposesPullRequest: true })

    expect(proposed.checks.find((check) => !check.passed)?.name).toBe(
      'no pull request was proposed',
    )
  })

  test('has its hidden files written only before the commands that need them', async () => {
    const clock = virtualClock()

    const deployment = fakeDeployment({
      clock,
      teams: { solo: fixes },
      // The check fails until its hidden file is there; the harness's own commands succeed.
      exec: (command, session) => ({
        exitCode:
          !command.startsWith('node --test') || session.files.has('checks/hidden.test.js') ? 0 : 1,
        output: '',
      }),
    })

    const record = await runTask(
      deployment,
      {
        task: task({
          id: 'hidden',
          hidden: { 'checks/hidden.test.js': 'ok\n' },
          checks: [{ run: 'node --test checks/' }, { exists: 'checks/hidden.test.js' }],
        }),
        team: 'solo',
        attempt: 1,
      },
      testSettings(clock),
    )

    // The command saw the hidden file; the check on what the session left did not.
    expect(record.checks.map((check) => check.passed)).toEqual([true, false])
  })
})
