import { createConductorAgent } from '../agents/conductor'
import { createNarratorAgent } from '../agents/narrator'
import { createReviewerAgent } from '../agents/reviewer'
import { createVendorMemberAgent, type VendorMemberHarness } from '../agents/vendor-member'
import { createWorkerAgent } from '../agents/worker'
import { vendorHarnessInfo } from '../vendor/harnesses'
import { defineShuttleAgent, type ShuttleAgent } from './agent'
import { SHUTTLE_TRAITS } from './traits'

/**
 * Shuttle's own agents, declared the way a host declares its own. Each is one declaration, so
 * two teams that name the same agent share it.
 */
export const conductorAgent = defineShuttleAgent({
  name: 'conductor',
  label: 'Conductor',
  description: 'Plans the work and delegates it to the team',
  ...SHUTTLE_TRAITS.conductor,
  definition: (run) => createConductorAgent(run.env, run.runId, run.storage),
})

export const workerAgent = defineShuttleAgent({
  name: 'worker',
  label: 'Worker',
  description: 'Implements a focused coding task in the shared session worktree',
  ...SHUTTLE_TRAITS.worker,
  definition: (run) => createWorkerAgent(run.env, run.runId, run.storage),
})

export const narratorAgent = defineShuttleAgent({
  name: 'narrator',
  label: 'Narrator',
  description: 'Answers questions about the session without interrupting the work',
  ...SHUTTLE_TRAITS.narrator,
  definition: (run) => createNarratorAgent(run.env, run.runId, run.storage),
})

export const reviewerAgent = defineShuttleAgent({
  name: 'reviewer',
  label: 'Reviewer',
  description: 'Reviews a pull request and drafts inline comments',
  ...SHUTTLE_TRAITS.reviewer,
  definition: (run) => createReviewerAgent(run.env, run.runId, run.storage),
})

function vendorAgent(harness: VendorMemberHarness): ShuttleAgent {
  const { label } = vendorHarnessInfo(harness)

  return defineShuttleAgent({
    name: harness,
    label,
    description: `${label}, working in the shared session worktree on the developer's own subscription`,
    harness,
    // A vendor agent's turn is its whole task: the limit counts a native worker's model turns.
    turnLimited: false,
    definition: () => createVendorMemberAgent(harness),
  })
}

/** The vendor agents a team can have as members: each runs its turns in the session's sandbox. */
export const vendorAgents = {
  codex: vendorAgent('codex'),
  claudeCode: vendorAgent('claude-code'),
  cursor: vendorAgent('cursor'),
  antigravity: vendorAgent('antigravity'),
} as const
