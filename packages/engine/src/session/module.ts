import { defineModule, type DefinitionRef } from '@swirls/looms/core'

import type { EngineEnv } from '../env'
import { neverExpire, type ApprovalPolicy } from '../ports/approvals'
import { SHUTTLE_TEAMS } from '../team/offered'
import type { SessionTeams } from '../team/team'
import { createBindSandboxEffect } from './bind-sandbox'
import { browserQueryMiddleware } from './browser-queries'
import { createDecideReviewGateEffect } from './decide-review-gate'
import { codingSession, reviewSession } from './definitions'
import { createPlaceSkillsEffect } from './place-skills'
import { createUpdatePlanEffect } from './plan'
import { createPreparePrPublishGateEffect } from './prepare-pr-publish-gate'
import { routing, transcript } from './projections'
import { createPublishPullRequestEffect } from './publish-pr'
import { createRunSetupEffect } from './run-setup'
import { createSaveWorkEffect } from './save-work'
import { shuttleModule } from './scope'
import {
  reportLeftRunning,
  reportPlan,
  reportPreview,
  reportSkills,
  requestPullRequest,
  requestSave,
  say,
  stopRequested,
} from './signals'
import { createSubmitReviewEffect } from './submit-review'
import { thinkingMiddleware } from './thinking-middleware'
import { createSessionThread } from './thread'
import { createWork } from './work-projection'

export interface ShuttleSessionOptions {
  readonly definitions?: readonly DefinitionRef[]
  readonly storage?: DurableObjectStorage
  readonly env: EngineEnv
  /** How long an approval waits, and whether the host decides it. Defaults to a person, forever. */
  readonly approvals?: ApprovalPolicy
  /** The teams a session can run on. Defaults to Shuttle's own team and its review team. */
  readonly teams?: SessionTeams
}

export function shuttleSession(options: ShuttleSessionOptions) {
  const { env, storage } = options
  const approvals = options.approvals ?? neverExpire

  const teams = options.teams ?? SHUTTLE_TEAMS

  return defineModule(shuttleModule, () => ({
    definitions: options.definitions ?? [codingSession, reviewSession],
    threads: {
      'shuttle-session': createSessionThread(teams),
    },
    projections: {
      routing,
      transcript,
      // Labels each agent by what it is on the session's team, so it needs the host's teams.
      work: createWork(() => teams),
    },
    signals: {
      say,
      requestPullRequest,
      requestSave,
      reportSkills,
      reportPlan,
      reportPreview,
      stopRequested,
      reportLeftRunning,
    },
    effects: {
      bindSandbox: createBindSandboxEffect(storage),
      decideReviewGate: createDecideReviewGateEffect(storage, approvals),
      preparePrPublishGate: createPreparePrPublishGateEffect(env, storage, approvals),
      publishPullRequest: createPublishPullRequestEffect(env, storage),
      placeSkills: createPlaceSkillsEffect(env, storage),
      runSetup: createRunSetupEffect(env, storage),
      saveWork: createSaveWorkEffect(env, storage),
      submitReview: createSubmitReviewEffect(env, storage),
      updatePlan: createUpdatePlanEffect(storage),
    },
    middleware: [thinkingMiddleware, browserQueryMiddleware],
  }))
}

export { say, routing, transcript, codingSession, reviewSession }
export type { InterjectionKind, SessionState } from './thread'
