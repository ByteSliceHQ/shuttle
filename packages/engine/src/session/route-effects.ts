import { cancel, emit, spawn, type LoomsIds, type RuntimeEffect } from '@swirls/looms/core'

import { SHUTTLE_TEAMS } from '../team/conducted'
import { answersOf, teamNamed, type ShuttleTeam } from '../team/team'
import { attributedWithFiles } from './attribution'
import { liveConductorThreadId } from './conductor'
import type { JsonObjectBuilder } from './json-object'
import { shuttleModule, type AttachmentRef } from './scope'
import type { PendingRoute, SessionState } from './thread'

export interface RouteResult {
  readonly summary: string
  readonly queued: boolean
  /** True when the message was handed to the live lead, which owes it a reply. */
  readonly lead?: boolean
}

type SteerMessage = {
  role: 'user'
  content: string
  name?: string
  attachments?: AttachmentRef[]
}

type SteerPayload = {
  turn: number
  messageId?: string
  message: SteerMessage
  interrupt: boolean
}

/** True for a string that is neither missing nor empty. */
function isPresent(value: string | undefined | null): value is string {
  return value !== undefined && value !== null && value !== ''
}

/**
 * A message for an agent. `sponsorId` marks it as work someone asked for: the turn it starts runs
 * on that person's sign-in (see `sponsor.ts`). Questions and brief changes carry none, so they
 * never change whose sign-in the work runs on.
 */
export function steerEvent(
  threadId: string,
  content: string,
  interrupt: boolean,
  messageId?: string,
  sponsorId?: string,
  attachments?: readonly AttachmentRef[],
) {
  const message: SteerMessage = { role: 'user', content }

  if (isPresent(sponsorId)) {
    message.name = sponsorId
  }

  // Sent to the model itself where it can read them. The text already says where each is.
  if (attachments !== undefined && attachments.length > 0) {
    message.attachments = [...attachments]
  }

  const payload: SteerPayload = { turn: 0, message, interrupt }

  if (isPresent(messageId)) {
    payload.messageId = messageId
  }

  return { type: 'agent.steered' as const, payload, threadId }
}

/**
 * Whether a stop reaches the session's lead: one that names nobody on a team whose lead takes
 * every message, or one whose target is the lead. Such a stop stops the agents the session
 * started for the lead too.
 */
export function stopReachesLead(
  state: SessionState,
  route: Pick<PendingRoute, 'targetThreadId'>,
  team: ShuttleTeam,
): boolean {
  const lead = liveConductorThreadId(state.conductor)

  if (team.router.kind === 'direct' && !isPresent(route.targetThreadId)) {
    return true
  }

  return lead !== null && (route.targetThreadId ?? state.workerThreadIds[0] ?? lead) === lead
}

export function routeForEffects(
  state: SessionState,
  route: PendingRoute,
  effects: RuntimeEffect[],
  ids: LoomsIds,
  sessionThreadId: string,
  runId: string,
  team: ShuttleTeam = teamNamed(SHUTTLE_TEAMS, null),
): RouteResult {
  const conductorThreadId = liveConductorThreadId(state.conductor)
  const text = attributedWithFiles(route, state.speakerIds, runId)
  const { attachments } = route

  const target =
    route.targetThreadId ??
    (route.kind === 'correction' || route.kind === 'stop'
      ? (state.workerThreadIds[0] ?? conductorThreadId)
      : conductorThreadId)

  // A team whose lead takes every message itself: nothing labels one, and the brief is the
  // lead's to keep, so a message is passed on in the person's words.
  const direct = team.router.kind === 'direct'
  const answers = answersOf(team)

  /** Passes the message to an agent for its next turn, or keeps it for a lead that is down. */
  const steer = (threadId: string | null): RouteResult => {
    if (!isPresent(threadId)) {
      return { summary: `queued for ${team.lead.name}`, queued: true }
    }

    effects.push(
      emit(
        steerEvent(threadId, text, false, route.messageId, route.author?.id, attachments),
        `steer_task_${route.messageId}`,
      ),
    )

    return threadId === conductorThreadId
      ? { summary: `steered ${team.lead.name}`, queued: false, lead: true }
      : { summary: `steered ${threadId}`, queued: false }
  }

  switch (route.kind) {
    case 'question': {
      // A team with nobody to answer beside the work has its lead answer.
      if (answers === null) {
        return steer(conductorThreadId)
      }

      // Whoever the team has answer questions: it replies beside the work.
      const childThreadId = ids.derive('thread', [sessionThreadId, answers.name, route.messageId])

      const narratorInput: JsonObjectBuilder = {
        text,
        messageId: route.messageId,
        sessionRunId: runId,
        brief: state.briefText,
        workers: state.workerThreadIds,
      }

      if (attachments !== undefined && attachments.length > 0) {
        narratorInput.attachments = [...attachments]
      }

      effects.push(
        emit(
          shuttleModule.input('agent.spawned', {
            childThreadId,
            agent: answers.name,
            role: 'aside',
            messageId: route.messageId,
          }),
          `narrator_${route.messageId}`,
        ),
        spawn({
          childThreadId,
          kind: 'agent',
          definitionName: answers.name,
          input: narratorInput,
        }),
      )

      return { summary: `answered by ${answers.name}`, queued: false }
    }

    case 'idea':

    case 'constraint': {
      // An agent that keeps a conversation of its own is left out: a message it did not ask for
      // would start another turn of it.
      const recipients = [
        ...(isPresent(conductorThreadId) ? [conductorThreadId] : []),
        ...state.workerThreadIds.filter((threadId) => state.helpers?.[threadId]?.steered !== false),
      ]

      if (direct) {
        if (recipients.length === 0) {
          return { summary: `queued for ${team.lead.name}`, queued: true }
        }

        for (const threadId of recipients) {
          effects.push(
            emit(
              steerEvent(threadId, text, false, route.messageId, undefined, attachments),
              `steer_${route.kind}_${route.messageId}_${threadId}`,
            ),
          )
        }

        return {
          summary: `${route.kind} to ${recipients.length} agents`,
          queued: false,
          lead: isPresent(conductorThreadId),
        }
      }

      const nextVersion = state.briefVersion + 1
      const nextBrief = `${state.briefText}\n\n[${route.kind} v${nextVersion}] ${text}`

      effects.push(
        emit(
          shuttleModule.input('brief.amended', {
            version: nextVersion,
            text: nextBrief,
            sourceMessageId: route.messageId,
          }),
          `brief_${route.messageId}`,
        ),
      )

      if (recipients.length === 0) {
        return { summary: `brief v${nextVersion}; queued for ${team.lead.name}`, queued: true }
      }

      for (const threadId of recipients) {
        effects.push(
          emit(
            steerEvent(
              threadId,
              `Brief v${nextVersion}: ${text}`,
              false,
              route.messageId,
              undefined,
              attachments,
            ),
            `steer_brief_${route.messageId}_${threadId}`,
          ),
        )
      }

      return {
        summary: `brief v${nextVersion} to ${recipients.length} agents`,
        queued: false,
        lead: isPresent(conductorThreadId),
      }
    }

    case 'correction': {
      if (!isPresent(target)) {
        return { summary: 'correction dropped (no target)', queued: false }
      }

      effects.push(
        emit(
          steerEvent(target, text, true, route.messageId, route.author?.id, attachments),
          `steer_correction_${route.messageId}`,
        ),
      )

      return { summary: `interrupted ${target}`, queued: false, lead: target === conductorThreadId }
    }

    case 'task': {
      // Only a team with no intake has a message go to the agent it was addressed to as it is.
      return steer(direct ? (route.targetThreadId ?? conductorThreadId) : conductorThreadId)
    }

    case 'stop': {
      // A stop that names nobody, on a team whose lead takes every message: the person means the
      // session. The lead's turn is abandoned and every helper it started is cancelled, so the
      // lead is not left to carry on with whatever a cancelled helper reported.
      if (direct && !isPresent(route.targetThreadId)) {
        if (isPresent(conductorThreadId)) {
          effects.push(
            emit(
              { type: 'agent.turn.stopped', payload: {}, threadId: conductorThreadId },
              `stop_${route.messageId}`,
            ),
          )
        }

        for (const threadId of state.workerThreadIds) {
          effects.push(cancel(threadId, `stop_cancel_${route.messageId}_${threadId}`))
        }

        return isPresent(conductorThreadId) || state.workerThreadIds.length > 0
          ? { summary: `stopped ${team.lead.name} and its helpers`, queued: false }
          : { summary: 'stop ignored (no target)', queued: false }
      }

      if (!isPresent(target)) {
        return { summary: 'stop ignored (no target)', queued: false }
      }

      effects.push(
        emit(
          {
            type: 'agent.turn.stopped',
            payload: {},
            threadId: target,
          },
          `stop_${route.messageId}`,
        ),
      )

      // Stopping the conductor abandons its turn but keeps the thread alive for follow-ups.
      if (target !== conductorThreadId) {
        effects.push(cancel(target, `stop_cancel_${route.messageId}`))
      }

      // The agents the session started for the lead are stopped with it: its own turn no longer
      // holds them, so nothing else would.
      if (target === conductorThreadId) {
        for (const threadId of Object.keys(state.helpers ?? {})) {
          effects.push(cancel(threadId, `stop_cancel_${route.messageId}_${threadId}`))
        }
      }

      return { summary: `stopped ${target}`, queued: false }
    }

    default: {
      const exhaustive: never = route.kind
      return exhaustive
    }
  }
}
