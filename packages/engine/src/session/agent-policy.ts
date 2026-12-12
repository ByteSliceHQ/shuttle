import { AgentPolicy } from '@shuttle/api'
import { isJsonObject, type JsonValue } from '@swirls/looms/core'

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

/** Vendor agents run their own tools outside Looms. Refuse before opening an unrestricted bridge. */
export function agentRestriction(
  policy: AgentPolicy,
  agent: string,
  input: JsonValue,
  turn: number,
  vendor: boolean,
): string | null {
  if (
    vendor &&
    (taskMode(policy, input) !== 'build' || agent === 'reviewer' || agent === 'narrator')
  ) {
    return 'This agent cannot guarantee read-only execution. Use a Shuttle worker for Plan or Review.'
  }

  if (agent === 'worker' && policy.workerTurns !== null && turn > policy.workerTurns) {
    return `Worker stopped at its limit of ${policy.workerTurns} model turns. Review the work before continuing.`
  }

  return null
}
