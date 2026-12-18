import { Predicate } from 'effect'

import { isJsonObject, type JsonValue } from '@swirls/looms/core'

import { REPORT_OPENING } from '../team/recruit'
import { teamAgents, type ShuttleTeam } from '../team/team'

/**
 * The most agents a session runs at once for the ones that recruit: helpers and members the
 * session started and has not seen end, with those it is about to start.
 */
export const MAX_HELPERS = 8

/** What an agent someone recruited is to the session: a helper of its own, or a team's member. */
export type RecruitedRole = 'helper' | 'member'

/** An agent the session was asked to start and has accepted, until it has started it. */
export interface PendingRecruit {
  readonly toolCallId: string
  /** The thread of the agent that asked. */
  readonly recruiter: string
  /** The name the agent to start is declared under. */
  readonly agent: string
  readonly role: RecruitedRole
  /** The task in the words of the agent that asked. */
  readonly task: string
  readonly input: JsonValue
}

/** A request the session will not start, until it has said so. */
export interface RefusedRecruit {
  readonly toolCallId: string
  readonly recruiter: string
  readonly agent: string
  readonly error: string
}

/** An agent the session started for another, while it works. */
export interface HelperRecord {
  readonly recruiter: string
  readonly toolCallId: string
  readonly agent: string
  readonly role: RecruitedRole
  /** The first line of what it was asked, for its report. */
  readonly task: string
  /**
   * False for an agent that keeps a conversation of its own (a vendor agent): a change to the
   * brief is not passed on to it, since a message it did not ask for starts another turn of it.
   */
  readonly steered: boolean
  /** True once the session was stopped: it ends without a report, so nothing wakes the lead. */
  readonly silent?: boolean
  /**
   * True for one the session is to cancel as soon as it can: one at work when a person stopped
   * the lead with the stop button, or one that started behind a stop because the stop was routed
   * while its start was already under way.
   */
  readonly stray?: boolean
}

export type ReportStatus = 'completed' | 'failed' | 'stopped'

/** What an agent ended with, until the session has passed it to whoever asked for it. */
export interface HelperReport {
  readonly childThreadId: string
  readonly recruiter: string
  readonly toolCallId: string
  readonly agent: string
  readonly task: string
  readonly status: ReportStatus
  readonly text: string
}

/** The message a report is passed on as: what the recruiter's reply to it names. */
export function reportMessageId(childThreadId: string): string {
  return `helper_report_${childThreadId}`
}

const TASK_LENGTH = 160

/** The first line of the task an agent was asked to do, short enough to head its report. */
export function taskLine(task: string): string {
  const line = task.trim().split('\n')[0]?.trim() ?? ''

  return line.length > TASK_LENGTH ? `${line.slice(0, TASK_LENGTH - 1).trimEnd()}…` : line
}

/**
 * What an agent's thread ended with, as text. A Looms agent ends with `{ text }`, or with that
 * under `output` beside the messages it took up on the way.
 */
export function outputText(output: JsonValue | undefined): string {
  if (Predicate.isString(output)) {
    return output
  }

  if (!isJsonObject(output)) {
    return output === undefined || output === null ? '' : JSON.stringify(output)
  }

  if (Predicate.isString(output.text)) {
    return output.text
  }

  return 'output' in output ? outputText(output.output) : JSON.stringify(output)
}

const HEADINGS = {
  completed: 'finished',
  failed: 'failed',
  stopped: 'stopped by a person before it finished',
} satisfies Record<ReportStatus, string>

const EMPTY = {
  completed: 'It ended without saying anything.',
  failed: 'It failed without saying why.',
  stopped: 'Do not start it again unless someone asks.',
} satisfies Record<ReportStatus, string>

/**
 * A report as whoever asked for the agent reads it: a first line that names it as a report, what
 * the agent was asked, and what it ended with.
 */
export function reportText(label: string, report: HelperReport): string {
  const body = report.text.trim()

  const task = report.task === '' ? [] : [`Its task: ${report.task}`]

  return [
    `${REPORT_OPENING} ${label}: ${HEADINGS[report.status]}]`,
    ...task,
    '',
    body === '' ? EMPTY[report.status] : body,
  ].join('\n')
}

/** What people see an agent of the team called, or its name where the team does not declare it. */
export function labelOf(team: ShuttleTeam, agent: string): string {
  return teamAgents(team).find((declared) => declared.name === agent)?.label ?? agent
}

/**
 * What `agent` would be to the session if the agent on `recruiter`'s thread started it, or null
 * when that agent may not: a team's lead starts its own helper and its team's members, and
 * nobody else starts anyone.
 */
export function recruitedRole(
  team: ShuttleTeam,
  lead: string | null,
  recruiter: string,
  agent: string,
): RecruitedRole | null {
  if (lead === null || recruiter !== lead) {
    return null
  }

  if (team.lead.helper?.name === agent) {
    return 'helper'
  }

  return team.members.some((member) => member.name === agent) ? 'member' : null
}
