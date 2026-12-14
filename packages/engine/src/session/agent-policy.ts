import { AgentPolicy } from '@shuttle/api'
import { isJsonObject, type JsonValue } from '@swirls/looms/core'

import { shuttleTraits, type AgentTraitsOf } from '../team/traits'

const KEY = 'shuttle:agent-policy'
const DEFAULT: AgentPolicy = { mode: 'build', workerTurns: null }

export async function readAgentPolicy(
  storage?: Pick<DurableObjectStorage, 'get'>,
): Promise<AgentPolicy> {
  const saved = await storage?.get(KEY)
  // Invalid saved permissions must not silently become writable.
  return saved === undefined ? DEFAULT : AgentPolicy.parse(saved)
}

export async function saveAgentPolicy(
  storage: Pick<DurableObjectStorage, 'put'>,
  policy: AgentPolicy,
) {
  const checked = AgentPolicy.parse(policy)
  await storage.put(KEY, checked)
  return checked
}

/** A delegated task can narrow the session's permissions, never widen them. */
export function taskMode(policy: AgentPolicy, input: JsonValue): AgentPolicy['mode'] {
  if (policy.mode !== 'build') {
    return policy.mode
  }

  return isJsonObject(input) && (input.mode === 'plan' || input.mode === 'review')
    ? input.mode
    : 'build'
}

/**
 * Why an agent's turn is refused under the session's permissions, or null when it may run.
 *
 * Goes by what the agent was declared with (`traitsOf`), never by its name. A vendor agent runs
 * tools of its own outside Looms, so it is refused, before an unrestricted bridge is opened,
 * wherever only reading is allowed: in a plan or a review, and as an agent declared read-only.
 * An agent handed a task stops at the session's limit on model turns; a team's lead has none.
 */
export function agentRestriction(
  policy: AgentPolicy,
  agent: string,
  input: JsonValue,
  turn: number,
  vendor: boolean,
  traitsOf: AgentTraitsOf = shuttleTraits,
): string | null {
  const traits = traitsOf(agent)

  if (vendor && (taskMode(policy, input) !== 'build' || traits?.readOnly === true)) {
    return 'This agent cannot guarantee read-only execution. Use a Shuttle worker for Plan or Review.'
  }

  if (traits?.turnLimited === true && policy.workerTurns !== null && turn > policy.workerTurns) {
    // Named as the team declares it: a worker on Shuttle's conducted team, a helper on another.
    const name = `${agent.charAt(0).toUpperCase()}${agent.slice(1)}`

    return `${name} stopped at its limit of ${policy.workerTurns} model turns. Review the work before continuing.`
  }

  return null
}
