import { agent } from '@swirls/looms/agent'
import { approval } from '@swirls/looms/approval'
import { evaluator } from '@swirls/looms/evaluator'

import { createConductorAgent } from './agents/conductor'
import { intake } from './agents/intake'
import { createNarratorAgent } from './agents/narrator'
import { createReflectorAgent } from './agents/reflector'
import { createReviewerAgent } from './agents/reviewer'
import { createVendorMemberAgent } from './agents/vendor-member'
import { createWorkerAgent } from './agents/worker'
import { resolveEvaluator, resolveLlm } from './config'
import type { ShuttleHost } from './ports/host'
import { resolveHost } from './ports/host'
import { pulls } from './pulls/module'
import { reflect } from './reflect/module'
import { codingSession, reviewSession, shuttleSession } from './session/module'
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
  const { env, ports } = resolveHost(host)
  const storage = options.storage
  const llm = resolveLlm(env, ports.credentials, storage, runId, ports.llm)
  const { evaluator: evaluatorAdapter, evaluatorPolicy } = resolveEvaluator(env)
  const conductor = createConductorAgent(env, runId, storage)
  const worker = createWorkerAgent(env, runId, storage)
  const narrator = createNarratorAgent(env, runId, storage)
  const reflector = createReflectorAgent(env, runId)
  const reviewer = createReviewerAgent(env, runId, storage)

  return [
    agent({
      definitions: [
        conductor,
        worker,
        // Vendor agents the conductor can delegate to in a hybrid session.
        createVendorMemberAgent('codex'),
        createVendorMemberAgent('claude-code'),
        createVendorMemberAgent('cursor'),
        createVendorMemberAgent('antigravity'),
        narrator,
        reflector,
        reviewer,
      ],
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
    }),
    reflect(),
    pulls({ env, sessionStart: ports.sessionStart }),
    workspace(),
  ]
}
