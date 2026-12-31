import type { RepoRef } from '@shuttle/core/repo-ref'
import { hostPlanBrief, type PlanItem } from '@shuttle/core/session-progress'
import { worktreeRepoPath } from '@shuttle/sandbox/workspace'
import type { LoomsIds } from '@swirls/looms/core'

import { attributed, attributedWithFiles } from './attribution'
import type { AttachmentRef } from './scope'
import type { PendingMessage } from './thread'

export type LeadEndReason = 'failed' | 'cancelled' | 'completed'

export type LeadState =
  | {
      readonly status: 'starting'
      readonly generation: number
      readonly queued: readonly PendingMessage[]
    }
  | {
      readonly status: 'live'
      readonly threadId: string
      readonly generation: number
    }
  | {
      readonly status: 'down'
      readonly generation: number
      readonly reason: LeadEndReason
      readonly queued: readonly PendingMessage[]
    }

export function initialLead(): LeadState {
  return { status: 'starting', generation: 0, queued: [] }
}

export function liveLeadThreadId(lead: LeadState): string | null {
  return lead.status === 'live' ? lead.threadId : null
}

export function shouldSpawnLead(lead: LeadState): boolean {
  switch (lead.status) {
    case 'starting':
      return true
    case 'down':
      return lead.queued.length > 0
    case 'live':
      return false

    default: {
      const exhaustive: never = lead

      return exhaustive
    }
  }
}

/** The thread of a session's lead: `lead` is the name of the agent that leads the session's team. */
export function leadChildThreadId(
  ids: LoomsIds,
  sessionThreadId: string,
  generation: number,
  lead: string,
): string {
  return generation === 0
    ? ids.derive('thread', [sessionThreadId, lead])
    : ids.derive('thread', [sessionThreadId, lead, String(generation)])
}

export function markLeadLive(lead: LeadState, threadId: string): LeadState {
  return {
    status: 'live',
    threadId,
    generation: lead.generation,
  }
}

/** Idempotent: only transitions away from `live` when `threadId` is the current lead. */
export function markLeadDown(lead: LeadState, threadId: string, reason: LeadEndReason): LeadState {
  if (lead.status !== 'live' || lead.threadId !== threadId) {
    return lead
  }

  return {
    status: 'down',
    generation: lead.generation + 1,
    reason,
    queued: [],
  }
}

export function queueForLead(lead: LeadState, message: PendingMessage): LeadState {
  switch (lead.status) {
    case 'starting':
    case 'down':
      return {
        ...lead,
        queued: [...lead.queued, message],
      }
    case 'live':
      return lead

    default: {
      const exhaustive: never = lead

      return exhaustive
    }
  }
}

export function leadEndReason(eventType: string | undefined): LeadEndReason {
  switch (eventType) {
    case 'runtime.thread.failed':
      return 'failed'
    case 'runtime.thread.cancelled':
      return 'cancelled'
    case 'runtime.thread.completed':
      return 'completed'
    case undefined:
    default:
      return 'failed'
  }
}

export interface LeadPromptInput {
  readonly runId: string
  readonly goal: string
  /** What people sent the work since the goal, oldest first; see `SessionState.said`. */
  readonly said: readonly string[]
  readonly repoUrl: string | null
  readonly repos: readonly RepoRef[]
  readonly lessons: readonly { id: string; text: string; scope?: string }[]
  readonly playbookVersion: number
  readonly leadState: LeadState
  /** Everyone who has spoken in the session; see `SessionState.speakerIds`. */
  readonly speakerIds?: readonly string[]
  /** The name of the agent that leads the session's team. */
  readonly lead: string
  /** True for a session on a pull request, whose lead reads the repositories and changes nothing. */
  readonly reviews: boolean
  /** The steps the session's host gave it, as they stand. Absent or empty: none. */
  readonly givenPlan?: readonly PlanItem[]
}

export function buildLeadInput(input: LeadPromptInput): string {
  const { leadState } = input
  const { lead } = input
  const queued = leadState.status === 'live' ? [] : leadState.queued

  const lessonBlock =
    input.lessons.length > 0
      ? `\n\nPlaybook v${input.playbookVersion}:\n${input.lessons.map((lesson) => `- ${lesson.text}`).join('\n')}`
      : ''

  const repoBlock = input.reviews
    ? ''
    : input.repos.length > 0
      ? `\n\nLinked repositories (edit only these session worktrees; Shuttle publishes PRs from them):\n${input.repos
          .map((repo) => `- ${repo.label}: ${worktreeRepoPath(input.runId, repo.dir)}`)
          .join('\n')}`
      : `\n\nRepo: ${input.repoUrl ?? 'local demo workspace'}\nNo repositories are linked, so this session cannot open pull requests. All work goes in the session worktree, ${worktreeRepoPath(input.runId, 'demo')}: name that path in each task. Files written anywhere else are not shown to the people in the session, not saved, and not shared.`

  const restartBlock =
    leadState.status === 'down'
      ? `\n\nPrevious ${lead} ended (${leadState.reason}). Continue the work.`
      : leadState.generation > 0
        ? `\n\nPrevious ${lead} ended. Continue the work.`
        : ''

  // A new lead has none of the conversation the one before it had: it is told what was asked.
  // What is still queued for it is listed below instead.
  const queuedTexts = new Set(queued.map((message) => attributed(message, input.speakerIds ?? [])))
  const said = input.said.filter((text) => !queuedTexts.has(text))

  const saidBlock =
    leadState.generation > 0 && said.length > 0
      ? `\n\nWhat people sent the work since the goal, oldest first:\n${said.map((text) => `- ${text}`).join('\n')}`
      : ''

  const queuedBlock =
    queued.length > 0
      ? `\n\nQueued user messages:\n${queued
          .map(
            (message) => `- ${attributedWithFiles(message, input.speakerIds ?? [], input.runId)}`,
          )
          .join('\n')}`
      : ''

  // The steps the host gave, with their ids: without them a lead writes a plan of its own
  // beside the host's, whose steps then never move.
  const planBlock =
    input.givenPlan !== undefined && input.givenPlan.length > 0
      ? `\n\n${hostPlanBrief(input.givenPlan)}`
      : ''

  return `${input.goal}${lessonBlock}${repoBlock}${planBlock}${saidBlock}${restartBlock}${queuedBlock}`
}

export type LeadSpawnReason = 'initial' | LeadEndReason

export function spawnReason(lead: LeadState): LeadSpawnReason {
  switch (lead.status) {
    case 'starting':
      return 'initial'
    case 'down':
      return lead.reason
    case 'live':
      return 'initial'

    default: {
      const exhaustive: never = lead

      return exhaustive
    }
  }
}

/** Files attached to the messages a lead starts with, for its first message. */
export function queuedAttachments(lead: LeadState): AttachmentRef[] {
  return lead.status === 'live'
    ? []
    : lead.queued.flatMap((message) => [...(message.attachments ?? [])])
}
