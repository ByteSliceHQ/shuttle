import { z } from 'zod'

import { AskUserAnswers, askUserAnswerText } from '@shuttle/api'
import {
  decodeSessionEvent,
  type SessionEvent as DecodedSessionEvent,
  type SessionEventOf,
} from '@shuttle/core/session-events'
import { asJson, type AnyEventEnvelope } from '@swirls/looms/core'

import { compactJson } from '../../lib/cn'
import { hasText } from '../../lib/text'

export type SessionEvent = AnyEventEnvelope

export interface EventSummary {
  readonly title: string
  readonly detail?: string
}

interface EventFamily {
  readonly family: string
  readonly prefix: string
  readonly color: string
}

/** Longest prefix wins, so `runtime.wait` beats `runtime`. */
const families: readonly EventFamily[] = [
  { family: 'shuttle', prefix: 'shuttle.', color: 'oklch(0.74 0.13 245)' },
  { family: 'reflect', prefix: 'reflect.', color: 'oklch(0.74 0.12 300)' },
  { family: 'agent', prefix: 'agent.', color: 'oklch(0.78 0.12 200)' },
  { family: 'evaluator', prefix: 'evaluator.', color: 'oklch(0.8 0.12 120)' },
  { family: 'approval', prefix: 'approval.', color: 'oklch(0.8 0.14 70)' },
  { family: 'wait', prefix: 'runtime.wait', color: 'oklch(0.8 0.14 85)' },
  { family: 'effect', prefix: 'runtime.effect', color: 'oklch(0.66 0.02 265)' },
  { family: 'runtime', prefix: 'runtime.', color: 'oklch(0.76 0.13 155)' },
].toSorted((left, right) => right.prefix.length - left.prefix.length)

const fallbackFamily: EventFamily = { family: 'other', prefix: '', color: 'oklch(0.6 0.01 265)' }

function familyFor(type: string): EventFamily {
  return families.find((entry) => type.startsWith(entry.prefix)) ?? fallbackFamily
}

/** A message's words, when it has any. */
function contentOf(message: { readonly content: string }): string | undefined {
  return hasText(message.content) ? message.content : undefined
}

function definitionLabel(payload: {
  readonly kind: string
  readonly definitionName: string
}): string {
  return `${payload.kind}:${payload.definitionName}`
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function summarizeAgent(event: DecodedSessionEvent): EventSummary | undefined {
  if (event.type === 'agent.message.received') {
    return { title: 'message received', detail: contentOf(event.payload.message) }
  }

  if (event.type === 'agent.turn.started') {
    return { title: 'turn started', detail: `turn ${event.payload.turn}` }
  }

  if (event.type === 'agent.turn.text_delta') {
    return { title: 'text delta', detail: event.payload.delta }
  }

  if (event.type === 'agent.turn.thinking_delta') {
    return { title: 'thinking delta', detail: event.payload.delta }
  }

  if (event.type === 'agent.message') {
    const { message } = event.payload
    const calls = message.toolCalls?.length ?? 0

    return {
      title: 'agent message',
      detail: contentOf(message) ?? (calls > 0 ? plural(calls, 'tool call') : undefined),
    }
  }

  if (event.type === 'agent.tool_call.requested') {
    const call = event.payload.toolCall

    return { title: `tool ${call.name}`, detail: compactJson(call.arguments) }
  }

  if (event.type === 'agent.tool.result') {
    const { error } = event.payload

    return {
      title: `${hasText(error) ? 'tool error' : 'tool result'} ${event.payload.name}`,
      detail: error ?? compactJson(event.payload.result),
    }
  }

  if (event.type === 'agent.steered') {
    return {
      title: event.payload.interrupt === true ? 'steered (interrupt)' : 'steered',
      detail: contentOf(event.payload.message),
    }
  }

  if (event.type === 'agent.turn.stopped') {
    return { title: 'turn stopped' }
  }

  if (event.type === 'agent.turn.usage') {
    return {
      title: 'token usage',
      detail: `in ${event.payload.input} · out ${event.payload.output}`,
    }
  }

  if (event.type === 'agent.effects.requested') {
    return {
      title: 'effects requested',
      detail: event.payload.effects.map((effect) => effect.type).join(', '),
    }
  }

  if (event.type === 'agent.spawn.requested') {
    return { title: 'spawn', detail: definitionLabel(event.payload) }
  }

  return undefined
}

function summarizeRuntime(event: DecodedSessionEvent, raw: SessionEvent): EventSummary | undefined {
  if (event.type === 'runtime.run.started') {
    return { title: 'run started', detail: definitionLabel(event.payload) }
  }

  if (event.type === 'runtime.run.completed') {
    const { error } = event.payload

    return {
      title: hasText(error) ? 'run failed' : 'run completed',
      detail: error ?? compactJson(event.payload.output),
    }
  }

  if (event.type === 'runtime.run.launched') {
    return {
      title: 'run launched',
      detail: `${definitionLabel(event.payload)} · ${event.payload.runId}`,
    }
  }

  if (event.type === 'runtime.thread.started') {
    return { title: 'thread started', detail: definitionLabel(event.payload) }
  }

  if (event.type === 'runtime.thread.completed') {
    return { title: 'thread completed', detail: compactJson(event.payload.output) }
  }

  if (event.type === 'runtime.thread.failed') {
    return { title: 'thread failed', detail: event.payload.error }
  }

  if (event.type === 'runtime.thread.cancelled') {
    return { title: 'thread cancelled', detail: event.payload.reason }
  }

  if (event.type === 'runtime.wait.registered') {
    const { on } = event.payload

    if (!('type' in on)) {
      return { title: 'wait registered' }
    }

    return { title: 'wait registered', detail: [on.type].flat().join(', ') }
  }

  if (event.type === 'runtime.wait.satisfied') {
    return { title: 'wait satisfied', detail: event.payload.event.type }
  }

  if (event.type === 'runtime.effect.failed') {
    return { title: 'effect failed', detail: event.payload.error }
  }

  // The whole signal, not only the fields the catalog declares.
  if (event.type === 'runtime.signal.received') {
    return { title: 'signal', detail: compactJson(asJson(raw.payload)) }
  }

  return undefined
}

function teamDetail(team: {
  readonly codex: boolean
  readonly claudeCode: boolean
  readonly cursor: boolean
  readonly antigravity: boolean
}): string {
  const members: readonly (readonly [boolean, string])[] = [
    [team.codex, 'codex'],
    [team.claudeCode, 'claude-code'],
    [team.cursor, 'cursor'],
    [team.antigravity, 'antigravity'],
  ]

  return members.flatMap(([on, name]) => (on ? [name] : [])).join(', ')
}

function summarizeShuttle(event: DecodedSessionEvent): EventSummary | undefined {
  if (event.type === 'shuttle.user.said') {
    return { title: 'user said', detail: event.payload.text }
  }

  if (event.type === 'shuttle.routed') {
    return { title: `routed → ${event.payload.kind}`, detail: event.payload.summary }
  }

  if (event.type === 'shuttle.playbook.loaded') {
    return {
      title: `playbook v${event.payload.version} loaded`,
      detail: `${event.payload.lessons.length} lessons`,
    }
  }

  if (event.type === 'shuttle.agent.spawned') {
    return { title: `${event.payload.agent} spawned`, detail: event.payload.childThreadId }
  }

  if (event.type === 'shuttle.agent.replied') {
    return { title: `replied (${event.payload.status})`, detail: event.payload.replyTo }
  }

  if (event.type === 'shuttle.helper.requested') {
    return { title: `${event.payload.agent} requested`, detail: event.payload.task }
  }

  if (event.type === 'shuttle.helper.refused') {
    return { title: `${event.payload.agent} refused`, detail: event.payload.error }
  }

  if (event.type === 'shuttle.turn.stop.requested') {
    return { title: 'stop requested', detail: event.payload.threadId }
  }

  if (event.type === 'shuttle.helper.reported') {
    return {
      title: `${event.payload.agent} reported (${event.payload.status})`,
      detail: event.payload.childThreadId,
    }
  }

  if (event.type === 'shuttle.reflection.launched') {
    return { title: 'reflection launched', detail: event.payload.runId }
  }

  if (event.type === 'shuttle.sandbox.moved') {
    const { from, to, fromSave } = event.payload

    return {
      title: 'sandbox moved',
      detail: `${from} → ${to}${fromSave ? ' (from last save)' : ''}`,
    }
  }

  if (event.type === 'shuttle.sandbox.move_failed') {
    return { title: 'move failed', detail: event.payload.error }
  }

  if (event.type === 'shuttle.work.save_requested') {
    return { title: 'save requested' }
  }

  if (event.type === 'shuttle.work.saved') {
    return { title: 'work saved', detail: event.payload.repos.join(', ') }
  }

  if (event.type === 'shuttle.work.save_failed') {
    return { title: 'save failed', detail: event.payload.error }
  }

  if (event.type === 'shuttle.team.changed') {
    return { title: 'team changed', detail: teamDetail(event.payload) }
  }

  if (event.type === 'shuttle.command.left_running') {
    return { title: 'command not stopped', detail: event.payload.reason }
  }

  if (event.type === 'shuttle.vendor.turn_started') {
    const { model } = event.payload

    return {
      title: `${event.payload.label} turn started`,
      detail: hasText(model) ? `turn ${event.payload.turn} · ${model}` : undefined,
    }
  }

  if (event.type === 'shuttle.vendor.message') {
    return { title: 'agent said', detail: event.payload.text }
  }

  if (event.type === 'shuttle.vendor.tool_started') {
    const call = event.payload.toolCall
    const args = call.arguments

    return {
      title: `ran ${call.name}`,
      detail: args.command ?? args.path ?? args.query,
    }
  }

  if (event.type === 'shuttle.vendor.tool_finished') {
    const { error } = event.payload

    return {
      title: hasText(error) ? 'tool failed' : 'tool finished',
      detail: error ?? event.payload.result,
    }
  }

  if (event.type === 'shuttle.turn.thought') {
    const { durationMs } = event.payload

    return {
      title: durationMs === undefined ? 'thought' : `thought (${(durationMs / 1000).toFixed(1)}s)`,
      detail: event.payload.text,
    }
  }

  return undefined
}

/** A decision on a gate other than `ask_user`, in the words the person gave with it. */
const OtherGateAnswer = z.object({ answer: z.string() })

/** What a decision answered: an `ask_user` gate's answers, or the words of another gate's. */
function answerDetail(
  payload: SessionEventOf<'approval.decided'>['payload']['payload'],
): string | undefined {
  const answers = AskUserAnswers.safeParse(payload)

  if (answers.success) {
    return askUserAnswerText(answers.data)
  }

  const words = OtherGateAnswer.safeParse(payload)

  return words.success ? words.data.answer : undefined
}

function decisionTitle(outcome: 'approve' | 'revise' | 'reject'): string {
  switch (outcome) {
    case 'approve':
      return 'approval granted'
    case 'revise':
      return 'approval sent back for revision'
    case 'reject':
      return 'approval declined'

    default: {
      const exhaustive: never = outcome

      return exhaustive
    }
  }
}

function summarizeApproval(event: DecodedSessionEvent): EventSummary | undefined {
  if (event.type === 'approval.requested') {
    return { title: 'approval requested', detail: event.payload.title }
  }

  if (event.type === 'approval.decided') {
    return {
      title: decisionTitle(event.payload.outcome),
      detail: answerDetail(event.payload.payload) ?? event.payload.actionId,
    }
  }

  if (event.type === 'approval.timed_out') {
    return { title: 'approval timed out', detail: event.payload.approvalId }
  }

  return undefined
}

export function summarizeEvent(event: SessionEvent): EventSummary {
  const decoded = decodeSessionEvent(event)

  const summary =
    decoded === undefined
      ? undefined
      : (summarizeShuttle(decoded) ??
        summarizeAgent(decoded) ??
        summarizeApproval(decoded) ??
        summarizeRuntime(decoded, event))

  return (
    summary ?? {
      title: event.type.replace(/^[a-z]+\./, ''),
      detail: compactJson(asJson(event.payload)),
    }
  )
}

export const eventFamilies: readonly string[] = [
  ...new Set([...families.map((entry) => entry.family), fallbackFamily.family]),
]

export function familyOf(type: string): string {
  return familyFor(type).family
}

export function familyColor(family: string): string {
  return families.find((entry) => entry.family === family)?.color ?? fallbackFamily.color
}

interface CachedMeta {
  readonly summary: EventSummary
  readonly family: string
  readonly searchText: string
}

const metaCache = new WeakMap<object, CachedMeta>()

export function eventMeta(event: SessionEvent): CachedMeta {
  const cached = metaCache.get(event)

  if (cached) {
    return cached
  }

  const summary = summarizeEvent(event)

  const meta: CachedMeta = {
    summary,
    family: familyOf(event.type),
    searchText: [event.type, event.threadId ?? '', summary.title, summary.detail ?? '']
      .join(' ')
      .toLowerCase(),
  }

  metaCache.set(event, meta)
  return meta
}
