import type { AgentPolicy, AgentTeam } from '@shuttle/api'
import type { RepoRef } from '@shuttle/core/repo-ref'
import type { PlanItem, PlanWritten, SessionProgress } from '@shuttle/core/session-progress'
import type { EventInput, JsonValue, RunState, RunStatusSnapshot } from '@swirls/looms/core'

import type { CredentialPayload, CredentialSummary } from './credentials/store'
import type { EngineEnv } from './env'
import type { HarnessId, VendorHarnessId } from './harness'
import type { SandboxPlacement } from './session/bind-sandbox'
import type { NativeBrowserAnswer } from './session/browser-queries'
import type { DefaultBranchesRefresh } from './session/default-branches'
import type { DigestSource } from './session/digest-source'
import type { PendingPlacement, SessionMove } from './session/handoff'
import type { SessionSkills, SkillsRefresh } from './session/place-skills'
import type { WorkSaved } from './session/saved-work'
import type { SessionStacks } from './session/stack-state'
import type { Team, TeamInput } from './team'
import type { SessionAccess } from './tenancy/access'
import type {
  VendorCatalogue,
  VendorModel,
  VendorModelChoice,
  VendorModelChoiceInput,
  VendorModelChoices,
} from './vendor/models'
import type { SessionActivity } from './workspace/module'

/** Narrow RPC surface we call on Looms Durable Object stubs. */
export interface LoomsRunStub {
  fetch(request: Request): Promise<Response>
  launch(args: {
    kind: string
    definitionName: string
    definitionVersion?: string
    input?: JsonValue
    attributes?: Record<string, string>
  }): Promise<void>
  status(): Promise<RunStatusSnapshot | null>
  /**
   * `wake: 'schedule'` answers once the events are committed and leaves the run to act on them
   * afterwards. Without it the call waits until the run parks, which can be a whole agent turn.
   */
  signal(
    events: ReadonlyArray<EventInput>,
    options?: { wake?: 'await' | 'schedule' },
  ): Promise<RunState>
  getRun(): Promise<RunState>
  startRun(args: {
    kind: string
    definitionName: string
    input?: JsonValue
  }): Promise<{ runId: string }>
  getLlmModel(): Promise<{ model: string }>
  setLlmModel(model: string): Promise<{ model: string }>
  getHarness(): Promise<{ harness: HarnessId }>
  setHarness(harness: string): Promise<{ harness: HarnessId }>
  initializeAgentPolicy(policy: AgentPolicy): Promise<void>
  getAgentPolicy(): Promise<AgentPolicy>
  setAgentPolicy(policy: AgentPolicy): Promise<AgentPolicy | null>
  getTeam(): Promise<{ team: Team }>
  /** The team of agents this session runs on, as the host declared it. */
  getAgentTeam(): Promise<AgentTeam>
  setTeam(team: TeamInput | null): Promise<{ team: Team }>
  getVendorModelChoices(): Promise<{ choices: VendorModelChoices }>
  setVendorModelChoice(
    harness: VendorHarnessId,
    choice: VendorModelChoiceInput | null,
  ): Promise<{ choice: VendorModelChoice }>
  getVendorCatalogue(harness: VendorHarnessId): Promise<VendorCatalogue | null>
  putVendorCatalogue(
    harness: VendorHarnessId,
    models: readonly VendorModel[],
  ): Promise<VendorCatalogue>
  getStreamTail(): Promise<number>
  getCredential(userId: string, harness: VendorHarnessId): Promise<CredentialPayload | null>
  putCredential(userId: string, harness: VendorHarnessId, payload: CredentialPayload): Promise<void>
  removeCredential(userId: string, harness: VendorHarnessId): Promise<boolean>
  listCredentials(userId: string): Promise<CredentialSummary[]>
  getAccess(): Promise<SessionAccess | null>
  setAccess(access: SessionAccess): Promise<SessionAccess>
  getSandboxName(): Promise<string | null>
  /** Saves this session's work and says whether that is all of `entries`, what it has on `sandboxName`. */
  confirmWorkSaved(sandboxName: string, entries: readonly string[]): Promise<WorkSaved>
  getSandboxPlacement(): Promise<SandboxPlacement | null>
  placeSandbox(
    placement: SandboxPlacement | null,
  ): Promise<{ sandboxName: string | null; moved: SessionMove | null }>
  placeSandboxLater(placement: SandboxPlacement | null): Promise<{ ok: true }>
  getSandboxMoves(): Promise<{ pending: PendingPlacement | null; last: SessionMove | null }>
  getSkills(): Promise<SessionSkills>
  refreshSkills(): Promise<SkillsRefresh>
  /** Fetches each linked repository's default branch into the session's sandbox. */
  refreshDefaultBranches(): Promise<DefaultBranchesRefresh>
  getSessionRepos(): Promise<readonly RepoRef[]>
  getDigestSource(): Promise<DigestSource>
  getSessionStacks(): Promise<SessionStacks>
  getSessionActivitySnapshot(): Promise<{ activity: SessionActivity; tail: number } | null>
  /** Where the session stands, as its progress projector last folded it. */
  getSessionProgress(): Promise<SessionProgress>
  /**
   * Replaces the session's plan with the host's. Null for a run that has not started, and a
   * refusal for a list that cannot be a plan.
   */
  setHostPlan(items: readonly PlanItem[]): Promise<PlanWritten | null>
  /** Hands a browser's answer to the question one of this run's own agents is waiting on. */
  answerBrowserQuery(
    requestId: string,
    answer: NativeBrowserAnswer,
  ): Promise<{ delivered: boolean }>
}

export function loomsStub(namespace: EngineEnv['LOOMS_RUN'], runId: string): LoomsRunStub {
  return namespace.getByName(runId)
}
