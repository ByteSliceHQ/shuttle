import { agent } from '@swirls/looms/agent'
import { approval } from '@swirls/looms/approval'
import { evaluator } from '@swirls/looms/evaluator'

import { intake } from './agents/intake'
import { createReflectorAgent } from './agents/reflector'
import { resolveEvaluator, resolveLlm } from './config'
import type { ShuttleHost } from './ports/host'
import { resolveHost } from './ports/host'
import { pulls } from './pulls/module'
import { reflect } from './reflect/module'
import { codingSession, reviewSession, shuttleSession } from './session/module'
import { offeredTeams } from './team/conducted'
import { teamDefinitions, traitsOfTeams } from './team/team'
import { workspace } from './workspace/module'

export interface ShuttleModulesOptions {
  readonly storage?: DurableObjectStorage
}

/**
 * Compose native Looms modules with Shuttle's custom session, reflect, pulls, and workspace modules.
 * This is the demo's showcase of custom module interoperability.
 */
export function shuttleModules(
  host: ShuttleHost,
  runId: string,
  options: ShuttleModulesOptions = {},
) {
  const resolved = resolveHost(host)
  const { env, ports } = resolved
  const teams = offeredTeams(resolved.teams, resolved.defaultTeam)
  const storage = options.storage

  const llm = resolveLlm(
    env,
    ports.credentials,
    storage,
    runId,
    ports.llm,
    traitsOfTeams(teams.offered),
  )

  const { evaluator: evaluatorAdapter, evaluatorPolicy } = resolveEvaluator(env)
  const reflector = createReflectorAgent(env, runId)

  return [
    agent({
      // Every agent the host's teams declare: a lead, the members it can hand work to (vendor
      // agents among them) and whoever answers questions. The reflector is Shuttle's own.
      definitions: [...teamDefinitions(teams.offered, { env, runId, storage }), reflector],
      llm,
      // Parallel workers can trip per-minute provider token/request limits; six attempts with
      // exponential backoff up to 30s (honoring Retry-After) rides out rate-limit windows
      // instead of failing a long-running worker after 3 seconds.
      llmRetry: {
        maxAttempts: 6,
        backoffMs: 2_000,
        maxBackoffMs: 30_000,
      },
    }),
    evaluator({
      definitions: [intake],
      evaluator: evaluatorAdapter,
      evaluatorPolicy,
    }),
    approval(),
    shuttleSession({
      definitions: [codingSession, reviewSession],
      storage,
      env,
      approvals: ports.approvals,
      teams,
    }),
    reflect(),
    pulls({ env, sessionStart: ports.sessionStart }),
    workspace({ defaultTeam: teams.defaultTeam }),
  ]
}
