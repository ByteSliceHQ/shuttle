import { cancel, emit, spawn, type LoomsIds, type RuntimeEffect } from '@swirls/looms/core'

import { SHUTTLE_TEAMS } from '../team/offered'
import { teamNamed, type ShuttleTeam } from '../team/team'
import { attributedWithFiles } from './attribution'
import type { JsonObjectBuilder } from './json-object'
import { liveLeadThreadId } from './lead'
import { shuttleModule, type AttachmentRef } from './scope'
import type { PendingRoute, SessionState } from './thread'

export interface RouteResult {
  readonly summary: string
  readonly queued: boolean
  /** True when the message was handed to the live lead, which owes it a reply. */
  readonly lead?: boolean
  /** The agent the message waits for, while it can still be withdrawn from it. */
  readonly steeredThreadId?: string
}

type SteerMessage = {
  role: 'user'
  content: string
  name?: string
  report?: boolean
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
 * A message that tells an agent something instead of asking for it: what a helper found, or the
 * plan the host gave. It is marked as a report, so a long conversation that is summarized keeps
 * the person's latest request and not this in its place.
 */
export function reportEvent(threadId: string, content: string, messageId: string) {
  const steer = steerEvent(threadId, content, false, messageId)

  return {
    ...steer,
    payload: { ...steer.payload, message: { ...steer.payload.message, report: true } },
  }
}

/**
 * Whether a stop reaches the session's lead: one that names nobody, or one whose target is the
 * lead. Such a stop stops the agents the session started for the lead too.
 */
export function stopReachesLead(
  state: SessionState,
  route: Pick<PendingRoute, 'targetThreadId'>,
): boolean {
  if (!isPresent(route.targetThreadId)) {
    return true
  }

  return route.targetThreadId === liveLeadThreadId(state.lead)
}

/**
 * A question asked beside the work, with what the work was asked: its goal and the latest
 * messages people sent it. The aside sees none of the lead's conversation otherwise.
 */
function askedBeside(question: string, state: SessionState): string {
  const said = state.said

  const asked = [
    `The session's goal: ${state.goal}`,
    ...(said.length === 0
      ? []
      : ['What people sent the work since, oldest first:', ...said.map((text) => `- ${text}`)]),
  ]

  return `${question}\n\n${asked.join('\n')}`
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
  const leadThreadId = liveLeadThreadId(state.lead)
  const text = attributedWithFiles(route, state.speakerIds, runId)
  const { attachments } = route

  // A message that names nobody is the lead's: it decides what to do about it.
  const target = route.targetThreadId ?? leadThreadId

  // Nothing labels a message, and the brief is the lead's to keep, so a message is passed on in
  // the person's words.
  const answers = team.aside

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

    return threadId === leadThreadId
      ? {
          summary: `steered ${team.lead.name}`,
          queued: false,
          lead: true,
          steeredThreadId: threadId,
        }
      : { summary: `steered ${threadId}`, queued: false, steeredThreadId: threadId }
  }

  switch (route.kind) {
    case 'question': {
      // A team with nobody to answer beside the work has its lead answer.
      if (answers === null) {
        return steer(leadThreadId)
      }

      // Whoever the team has answer questions: it replies beside the work.
      const childThreadId = ids.derive('thread', [sessionThreadId, answers.name, route.messageId])

      const asideInput: JsonObjectBuilder = {
        text: askedBeside(text, state),
        messageId: route.messageId,
        sessionRunId: runId,
      }

      if (attachments !== undefined && attachments.length > 0) {
        asideInput.attachments = [...attachments]
      }

      effects.push(
        emit(
          shuttleModule.input('agent.spawned', {
            childThreadId,
            agent: answers.name,
            role: 'aside',
            messageId: route.messageId,
          }),
          `aside_${route.messageId}`,
        ),
        spawn({
          childThreadId,
          kind: 'agent',
          definitionName: answers.name,
          input: asideInput,
        }),
      )

      return { summary: `answered by ${answers.name}`, queued: false }
    }

    case 'idea':

    case 'constraint': {
      // An agent that keeps a conversation of its own is left out: a message it did not ask for
      // would start another turn of it.
      const recipients = [
        ...(isPresent(leadThreadId) ? [leadThreadId] : []),
        ...state.workerThreadIds.filter((threadId) => state.helpers[threadId]?.steered !== false),
      ]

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
        lead: isPresent(leadThreadId),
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

      return { summary: `interrupted ${target}`, queued: false, lead: target === leadThreadId }
    }

    case 'task': {
      return steer(route.targetThreadId ?? leadThreadId)
    }

    case 'stop': {
      // A stop that names nobody: the person means the session. The lead's turn is abandoned and
      // every helper it started is cancelled, so the lead is not left to carry on with whatever a
      // cancelled helper reported.
      if (!isPresent(route.targetThreadId)) {
        if (isPresent(leadThreadId)) {
          effects.push(
            emit(
              { type: 'agent.turn.stopped', payload: {}, threadId: leadThreadId },
              `stop_${route.messageId}`,
            ),
          )
        }

        for (const threadId of state.workerThreadIds) {
          effects.push(cancel(threadId, `stop_cancel_${route.messageId}_${threadId}`))
        }

        return isPresent(leadThreadId) || state.workerThreadIds.length > 0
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

      // Stopping the lead abandons its turn but keeps the thread alive for follow-ups.
      if (target !== leadThreadId) {
        effects.push(cancel(target, `stop_cancel_${route.messageId}`))
      }

      // The agents the session started for the lead are stopped with it: its own turn no longer
      // holds them, so nothing else would.
      if (target === leadThreadId) {
        for (const threadId of Object.keys(state.helpers)) {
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
