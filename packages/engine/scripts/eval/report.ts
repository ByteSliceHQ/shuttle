import type { EvalResult } from './harness'
import type { RunRecord } from './run'

/** How one team did on a set of runs. Invalid runs are counted apart and never as failures. */
export interface Tally {
  readonly passed: number
  /** Runs that could be judged: passed or failed. */
  readonly judged: number
  readonly invalid: number
}

export function tally(records: readonly RunRecord[]): Tally {
  return {
    passed: records.filter((record) => record.verdict === 'pass').length,
    judged: records.filter((record) => record.verdict !== 'invalid').length,
    invalid: records.filter((record) => record.verdict === 'invalid').length,
  }
}

/**
 * The checks of the judged runs, counted one by one. It tells teams apart on a large task that
 * none of them gets entirely right.
 */
function tallyChecks(records: readonly RunRecord[]): Tally {
  const checks = records
    .filter((record) => record.verdict !== 'invalid')
    .flatMap((record) => record.checks)

  return {
    passed: checks.filter((check) => check.passed).length,
    judged: checks.length,
    invalid: 0,
  }
}

/** The share of judged runs that passed. Null when none could be judged. */
export function passRate(counted: Tally): number | null {
  return counted.judged === 0 ? null : counted.passed / counted.judged
}

function rate(counted: Tally): string {
  const share = passRate(counted)

  return share === null
    ? 'no valid run'
    : `${counted.passed}/${counted.judged} (${Math.round(share * 100)}%)`
}

function median(values: readonly number[]): number | null {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle]
  const lower = sorted[middle - 1]

  if (upper === undefined) {
    return null
  }

  return sorted.length % 2 === 1 || lower === undefined ? upper : (lower + upper) / 2
}

function count(value: number | null): string {
  if (value === null) {
    return 'not recorded'
  }

  return value >= 10_000 ? `${Math.round(value / 1000)}k` : String(Math.round(value))
}

function duration(ms: number | null): string {
  if (ms === null) {
    return 'not recorded'
  }

  const seconds = Math.round(ms / 1000)

  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`
}

/** Rows as a table, each column as wide as its widest cell. */
function table(rows: readonly (readonly string[])[]): string {
  const widths = rows.reduce<number[]>(
    (widest, row) => row.map((cell, column) => Math.max(widest[column] ?? 0, cell.length)),
    [],
  )

  return rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n')
}

/** A number per judged run of each record that has one. */
function across(
  records: readonly RunRecord[],
  read: (record: RunRecord) => number | null | undefined,
): number[] {
  return records
    .filter((record) => record.verdict !== 'invalid')
    .flatMap((record) => {
      const value = read(record)

      return value === null || value === undefined ? [] : [value]
    })
}

function failedChecks(record: RunRecord): string {
  const failed = record.checks.filter((check) => !check.passed)

  return failed.length === 0
    ? (record.reason ?? 'no reason given')
    : failed
        .map((check) => (check.detail === null ? check.name : `${check.name} (${check.detail})`))
        .join('; ')
}

/** One run in a list of them, with the session to open. */
function line(record: RunRecord, why: string): string {
  return `  ${record.team} / ${record.task} #${record.attempt} (${record.sessionId ?? 'no session'}): ${why}`
}

/** Which team did better, in a sentence, with how far the numbers can be trusted. */
function verdict(teams: readonly string[], records: readonly RunRecord[]): string {
  const scored = teams
    .map((team) => {
      const counted = tally(records.filter((record) => record.team === team))

      return { team, counted, share: passRate(counted) }
    })
    .toSorted((a, b) => (b.share ?? -1) - (a.share ?? -1))

  const [best, second] = scored

  if (best === undefined || best.share === null) {
    return 'No run could be judged, so this says nothing about any team.'
  }

  if (second === undefined) {
    return `${best.team} passed ${rate(best.counted)}.`
  }

  if (second.share === null) {
    return `${best.team} passed ${rate(best.counted)}; no run of ${second.team} could be judged.`
  }

  const fewest = Math.min(...scored.map((entry) => entry.counted.judged))
  const caution = fewest < 10 ? ` With ${fewest} judged runs a team, a run or two is noise.` : ''

  return best.share === second.share
    ? `No difference in passes: ${best.team} ${rate(best.counted)}, ${second.team} ${rate(second.counted)}. Compare turns, tokens and time below.${caution}`
    : `${best.team} passed more: ${rate(best.counted)} against ${second.team}'s ${rate(second.counted)}.${caution}`
}

/**
 * The eval as text: passes per task per team, the totals, what each team spent, and every run
 * that failed or could not be judged with its session, so it can be opened and read.
 */
export function report(teams: readonly string[], result: EvalResult): string {
  const { records } = result
  const of = (team: string) => records.filter((record) => record.team === team)
  const tasks = [...new Set(records.map((record) => record.task))]

  const passes = table([
    ['task', ...teams],
    ...tasks.map((task) => [
      task,
      ...teams.map((team) => rate(tally(of(team).filter((record) => record.task === task)))),
    ]),
    ['all tasks', ...teams.map((team) => rate(tally(of(team))))],
    ['checks passed', ...teams.map((team) => rate(tallyChecks(of(team))))],
    ['invalid runs', ...teams.map((team) => String(tally(of(team)).invalid))],
  ])

  const spent = table([
    ['per judged run (median)', ...teams],
    ['model turns', ...teams.map((team) => count(median(across(of(team), turnsOf))))],
    ['input tokens', ...teams.map((team) => count(median(across(of(team), inputOf))))],
    ['  from the cache', ...teams.map((team) => count(median(across(of(team), cachedOf))))],
    ['output tokens', ...teams.map((team) => count(median(across(of(team), outputOf))))],
    ['  spent thinking', ...teams.map((team) => count(median(across(of(team), thinkingOf))))],
    ['tool calls', ...teams.map((team) => count(median(across(of(team), callsOf))))],
    ['  replies with several', ...teams.map((team) => count(median(across(of(team), batchedOf))))],
    ['agents under the lead', ...teams.map((team) => count(median(across(of(team), helpersOf))))],
    ['time', ...teams.map((team) => duration(median(across(of(team), (record) => record.wallMs))))],
  ])

  const failed = records.filter((record) => record.verdict === 'fail')
  const invalid = records.filter((record) => record.verdict === 'invalid')

  const sections = [
    verdict(teams, records),
    passes,
    spent,
    failed.length === 0
      ? ''
      : ['Failed:', ...failed.map((record) => line(record, failedChecks(record)))].join('\n'),
    invalid.length === 0
      ? ''
      : [
          'Invalid (a model call, the sandbox or the deployment failed; not counted):',
          ...invalid.map((record) => line(record, record.reason ?? 'no reason given')),
        ].join('\n'),
    result.gaveUp === null
      ? ''
      : `Stopped early: ${result.gaveUp}. ${result.skipped.length} planned runs were never started.`,
  ]

  return sections.filter((section) => section !== '').join('\n\n')
}

function turnsOf(record: RunRecord) {
  return record.measured?.turns
}

function inputOf(record: RunRecord) {
  return record.measured?.inputTokens
}

function outputOf(record: RunRecord) {
  return record.measured?.outputTokens
}

function cachedOf(record: RunRecord) {
  return record.measured?.cachedTokens
}

function thinkingOf(record: RunRecord) {
  return record.measured?.thinkingTokens
}

function callsOf(record: RunRecord) {
  return record.measured?.toolCalls
}

function batchedOf(record: RunRecord) {
  return record.measured?.batchedReplies
}

function helpersOf(record: RunRecord) {
  return record.measured?.helpers
}
