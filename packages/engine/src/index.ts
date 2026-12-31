/**
 * What a host imports to run Shuttle inside its own Worker.
 *
 * A host's Durable Object class extends `ShuttleRun` (from `@shuttle/engine/worker`) and says who
 * the host is: `{ env, ports }`. Everything it does not pass in `ports` is what a standalone
 * Shuttle does. Nothing here needs a Worker to load, so a host's own code and tests can import it
 * anywhere. See `docs/hosting.md`.
 */
export { shuttleModules, type ShuttleModulesOptions } from './modules'
export {
  defineShuttleAgent,
  type AgentHarness,
  type AgentInstructionsSource,
  type AgentToolsSource,
  type DeclaredAgent,
  type ShuttleAgent,
  type WrappedAgent,
} from './team/agent'
export { defineTeam, type SessionTeams, type ShuttleTeam, type TeamDeclaration } from './team/team'
export { REVIEW_TEAM, SHUTTLE_TEAM } from './team/offered'
export {
  describeOffered,
  describeSessionTeam,
  describeTeam,
  startableTeams,
  type SessionLaunch,
} from './team/describe'
export { asideAgent, engineerAgent, reviewerAgent, vendorAgents, workerAgent } from './team/agents'
export {
  accessOf,
  narrowToMode,
  narrowToRecruiter,
  type TeamTool,
  type TeamToolEntry,
  type ToolAccess,
} from './team/grant'
export { type ShuttleToolbox, type TeamRun } from './team/toolbox'
export { shuttleInstructions, type ShuttleInstructions } from './team/instructions'
export {
  BROWSE_PREVIEW_INSTRUCTIONS,
  BROWSE_PREVIEW_TOOL,
  BrowsePreviewInput,
  createBrowsePreviewTool,
  resolvePreviewBrowserSetting,
  type BrowsePreviewToolOptions,
  type PreviewBrowserSetting,
} from './tools/browse-preview'
export {
  allowedDomainsFor,
  browserScreenshotDir,
  browserSessionKey,
  SHUTTLE_BROWSE_PREVIEW,
  validatePreviewUrl,
  type PreviewBrowserAction,
  type PreviewBrowserEngine,
  type PreviewBrowserInput,
  type PreviewBrowserMethod,
  type PreviewBrowserPolicy,
  type PreviewBrowserReadWhat,
  type PreviewBrowserResult,
  type PreviewBrowserSubmission,
  type PreviewBrowserTogetherItem,
  type PreviewBrowserViewport,
} from '@shuttle/sandbox/bridge/browser/protocol'
export {
  MICROSANDBOX_IMAGE_HEADER,
  MICROSANDBOX_LABELS_HEADER,
  MICROSANDBOX_MEMORY_HEADER,
  MICROSANDBOX_VCPUS_HEADER,
  microsandboxSpecHeaders,
  type MicrosandboxPolicy,
  type MicrosandboxSpec,
} from '@shuttle/sandbox/microsandbox'
export type { AgentTraits } from './team/traits'
export type { EngineEnv } from './env'
export type { LoomsRunStub } from './looms-stub'
export type { Actor, SessionAccess } from './tenancy/access'

export {
  fixedGitAccess,
  type GitAccess,
  type GithubPeople,
  type RepoAccessLevel,
  type RepoTokenRequest,
} from '@shuttle/git/access'
export {
  mayWrite,
  NoStoreError,
  type ScratchStores,
  type StoreAccess,
  type StoreCommit,
  type StoreDiffFile,
  type StorePublished,
  type StorePublishRequest,
  type StorePurpose,
  type StoreReader,
  type StoreRemote,
  type StoreRemoteRequest,
  type StoreTreeEntry,
} from '@shuttle/git/store/port'
export {
  defaultSessionRefs,
  gitRemoteStore,
  type GitRemoteStoreOptions,
} from '@shuttle/git/store/git-remote'
export type { GitRunner, GitRunResult } from '@shuttle/git/store/git-runner'
export { basicAuthHeaders, gitAuthEnv, type GitCredential } from '@shuttle/git/git-auth'
export {
  codeStorageStore,
  keyCodeStorageStore,
  keyCodeStorageTokens,
  type CodeStorageStoreOptions,
  type CodeStorageToken,
  type CodeStorageTokens,
} from '@shuttle/git/codestorage/store'
export {
  CheckoutError,
  checkoutRepos,
  type CheckedOut,
  type CheckoutOptions,
  type CheckoutRepo,
} from '@shuttle/sandbox/checkout'
export { sandboxGitRunner } from '@shuttle/sandbox/git-runner'
export {
  defaultSnapshotSource,
  type RepoSnapshot,
  type RepoSnapshotRequest,
  type RepoSnapshotSource,
} from '@shuttle/sandbox/snapshot-source'
export {
  DEMO_REPO,
  decodeRepoRefs,
  isDemoRepo,
  repoRefFromLegacy,
  RepoRefInvalid,
  RepoRefSchema,
  type RepoOrigin,
  type RepoRef,
} from '@shuttle/core/repo-ref'

export {
  resolveHost,
  type HostLlmPort,
  type HostLlmRequest,
  type HostLlmResolver,
  type HostPorts,
  type ResolvedHost,
  type ShuttleHost,
} from './ports/host'
export type { HostLlmModel, HostLlmProvider } from '@shuttle/api'

export {
  defineSkill,
  defineSkillBundle,
  fixedSkills,
  SkillInvalid,
  skillsRoot,
  type PlacedBundle,
  type PlacedSkill,
  type Skill,
  type SkillBundle,
  type SkillFile,
  type SkillsPort,
  type SkillsRequest,
} from '@shuttle/sandbox/skills'

export {
  actorOfActing,
  firstIdentity,
  noIdentity,
  orgOfActing,
  ownerOfActing,
  personIdentity,
  serviceIdentity,
  type ActingFor,
  type IdentityPort,
  type ServiceIdentityOptions,
} from './ports/identity'

export {
  admitSessionStart,
  openSessionStart,
  SessionStartRefusedError,
  type SessionStartKind,
  type SessionStartPort,
  type SessionStartRequest,
  type SessionStartVerdict,
} from './ports/session-start'

export {
  billedToLabel,
  sponsorCredentials,
  type CredentialAccess,
  type CredentialOwner,
  type CredentialPort,
  type ModelKeyRequest,
  type TurnCredentialRequest,
} from './ports/credentials'

export {
  expiryOf,
  hasExpired,
  neverExpire,
  POLICY_DECIDER,
  type ApprovalDecisionRequest,
  type ApprovalKind,
  type ApprovalPolicy,
  type ApprovalRequestInfo,
  type ApprovalVerdict,
  type ProposedRepository,
  type PullRequestProposal,
  type ReviewProposal,
} from './ports/approvals'

export {
  answerHeadlessQuestion,
  headlessOutcome,
  headlessProgress,
  HeadlessRequestError,
  headlessSessions,
  headlessSkills,
  refreshHeadlessDefaultBranches,
  refreshHeadlessSkills,
  sendHeadlessMessage,
  setHeadlessPlan,
  startHeadlessSession,
  stopHeadlessSession,
  type EnvironmentPort,
  type EnvironmentRequest,
  type HeadlessAnswer,
  type HeadlessEnvironment,
  type HeadlessMessage,
  type HeadlessSession,
  type HeadlessSessionRequest,
  type HeadlessSessions,
  type SessionSetup,
} from './headless/start'

export type { DefaultBranchesRefresh } from './session/default-branches'

export type { SessionSkills, SkillsRefresh } from './session/place-skills'

export type { ProgressReport } from './session/progress'

export {
  SESSION_PROGRESS_VERSION,
  type PlanItem,
  type PlanItemStatus,
  type PreviewTarget,
  type SessionAgent,
  type SessionAgentState,
  type SessionPlan,
  type SessionPreview,
  type SessionProgress,
  type SessionProgressKey,
  type SessionPullRequest,
} from '@shuttle/core/session-progress'

export {
  changesOf,
  outcomeOf,
  sessionOutcome,
  type ChangeReview,
  type QuestionKind,
  type SessionChange,
  type SessionOutcome,
  type SessionQuestion,
} from './headless/outcome'

export {
  changeHostFor,
  githubChangeHost,
  storeChangeHost,
  type ChangeCommitInput,
  type ChangeHost,
  type ChangeOpenInput,
  type ChangeStackInput,
  type GithubPullDetails,
  type NativeChangeStack,
  type ChangeCommitted,
  type OpenedChange,
} from './session/change-host'

export { noPeople, type PeoplePort } from './ports/people'
export type { PreviewKeys } from './ports/previews'

export {
  assetsApi,
  firehoseApi,
  portableApiModules,
  serveShuttle,
  sessionApi,
  terminalApi,
  type ApiModule,
  type ServeOptions,
} from './api/serve'
export type { ApiContext } from './api/base'
export { connectionsApi } from './api/connections'
