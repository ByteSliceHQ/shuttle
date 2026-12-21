import type { AgentTeam, TeamAgent } from '@shuttle/api'

import type { InterjectionKind } from './session-feed'

/** The agent that leads a team: its lead, or the reviewer of one on a pull request. */
export function leadOf(team: AgentTeam | null | undefined): TeamAgent | undefined {
  return team?.agents.find((agent) => agent.role === 'lead' || agent.role === 'reviewer')
}

/** The agent that answers a question beside the work, on a team that has one. */
export function asideOf(team: AgentTeam | null | undefined): TeamAgent | undefined {
  return team?.agents.find((agent) => agent.role === 'aside')
}

/** The names of the agents a team's lead hands work to. None until the team is known. */
export function memberNames(team: AgentTeam | null | undefined): readonly string[] {
  return (team?.agents ?? []).filter((agent) => agent.role === 'member').map((agent) => agent.name)
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * What a message that opens by addressing a member looks like: `@` and the member's name, or
 * the first word of a name with more than one (`@claude` for `claude-code`). Null for a team
 * whose lead has nobody to hand work to.
 */
export function addressedPattern(team: AgentTeam | null | undefined): RegExp | null {
  const names = memberNames(team).flatMap((name) => {
    const [first] = name.split('-')

    return first === undefined || first === '' || first === name ? [name] : [name, first]
  })

  // The longest first, so `@claude-code` is not read as `@claude` with something after it.
  const longestFirst = [...new Set(names)].toSorted((a, b) => b.length - a.length)

  return longestFirst.length === 0
    ? null
    : new RegExp(`^@(${longestFirst.map(escaped).join('|')})(?![\\w-])`, 'i')
}

/** Whether a message opens by addressing one of the team's members. */
export function isAddressed(text: string, team: AgentTeam | null | undefined): boolean {
  return addressedPattern(team)?.test(text.trimStart()) ?? false
}

/**
 * Whether a message can be aimed at a thread running this definition: an agent of the team that
 * Shuttle runs and that does the work. One that answers beside the work takes no steering, and
 * a vendor's agent is reached through the lead.
 */
export function isSteerable(definitionName: string, team: AgentTeam | null | undefined): boolean {
  const agent = team?.agents.find((candidate) => candidate.name === definitionName)

  return agent !== undefined && agent.role !== 'aside' && agent.harness === 'shuttle'
}

/** What the message box offers, which follows from the team the session runs on. */
export interface ComposerAffordances {
  /** Whether a message can be asked without interrupting: where the team has an agent for it. */
  readonly askAside: boolean
  /** What the empty box says. */
  readonly placeholder: string
}

const ATTACH = 'type @ to add files and sessions'

/** What the message box of a session on `team` offers. `asking` is true while asking beside the work. */
export function composerAffordances(
  team: AgentTeam | null | undefined,
  asking = false,
): ComposerAffordances {
  const askAside = asideOf(team) !== undefined
  const lead = leadOf(team)?.label.toLowerCase() ?? 'agent'

  if (askAside && asking) {
    return {
      askAside,
      placeholder: `Ask about the session. The ${lead} keeps working and does not see the question.`,
    }
  }

  return {
    askAside,
    placeholder: `Message the ${lead}, or ${ATTACH}. It reads each message before its next step.`,
  }
}

/**
 * How the box's choices become the kind a message is sent with. Asking beside the work is a
 * question; a message addressed to a member is work for it, so it is never answered as a
 * question; any other is sent as written, for the lead to decide what it is.
 */
export function forcedKindOf(
  team: AgentTeam | null | undefined,
  choice: { readonly asking: boolean; readonly addressed: boolean },
): InterjectionKind | undefined {
  if (composerAffordances(team).askAside && choice.asking) {
    return 'question'
  }

  return choice.addressed ? 'task' : undefined
}

/**
 * Who a message is on its way to: the agent that answers beside the work for one asked that way,
 * else the lead.
 */
export function directRecipient(
  team: AgentTeam | null | undefined,
  forcedKind: InterjectionKind | undefined,
): TeamAgent | undefined {
  return forcedKind === 'question' ? (asideOf(team) ?? leadOf(team)) : leadOf(team)
}

/** What a page says of a team before a session is started on it. */
export interface TeamSummary {
  /** How a message sent to the session reaches its agents. */
  readonly messages: string
  /** Who does the work, and who they hand it to. */
  readonly agents: string
}

function listed(labels: readonly string[]): string {
  const [last, ...rest] = labels.toReversed()

  if (last === undefined) {
    return ''
  }

  return rest.length === 0 ? last : `${rest.toReversed().join(', ')} or ${last}`
}

/**
 * A team in two sentences a person can check against what they then see: how their messages are
 * taken, and who works. Said from the team's own declaration, so a host's team reads as itself.
 */
export function teamSummary(team: AgentTeam): TeamSummary {
  const lead = leadOf(team)?.label.toLowerCase() ?? 'agent'
  const aside = asideOf(team)

  const members = team.agents.filter((agent) => agent.role === 'member').map((agent) => agent.label)

  const recruits = team.agents.some((agent) => agent.role === 'helper')

  const messages =
    aside === undefined
      ? `Every message goes straight to the ${lead}, which reads it before its next step.`
      : `Every message goes straight to the ${lead}, which reads it before its next step. Ask without interrupting and it is answered beside the work.`

  const helpers = recruits ? ', and recruits helpers when the work calls for it' : ''

  const agents =
    members.length > 0
      ? `The ${lead} works in the session's sandbox and hands work to ${listed(members)}${helpers}. Every thread is inspectable.`
      : recruits
        ? `One ${lead} does the work itself in the session's sandbox, and recruits helpers when the work calls for it. Every thread is inspectable.`
        : `One ${lead} does the work itself in the session's sandbox. Every thread is inspectable.`

  return { messages, agents }
}
