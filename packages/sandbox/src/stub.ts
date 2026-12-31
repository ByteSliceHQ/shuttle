import type { BridgeAskAnswer, BridgePlanAnswer, BridgeSteer } from '../bridge/protocol'
import type { AgentEventsPage, AgentRunInput, AgentRunState } from './agent-runs'
import type { SetupRequest, SetupResult } from './environment'
import type { SandboxMachineInfo } from './providers/types'
import type { SessionSandbox } from './session-sandbox'
import type { SessionSnapshot, WorktreeAsked } from './session-sync'
import type { SessionOnDisk } from './sessions-on-disk'
import type { PlacedFile } from './skills'
import type { UnsavedRepository } from './unsaved-on-disk'
import type {
  ChangesetResult,
  CheckoutRefInput,
  ExecOptions,
  LayerAddress,
  LayerChangesetInput,
  RepoRef,
  NewLayerResult,
  SealLayerResult,
  StackStatus,
  WorktreeResult,
} from './workspace'
import type { SummaryRepo, WorkspaceSummary } from './workspace-summary'
import type { WorktreeFile, WorktreeWrite } from './worktree-file'

/** RPC surface of SessionSandbox / WorkspaceSandbox. */
export interface SessionSandboxStub {
  ensureRepos(
    runId: string,
    repos: readonly RepoRef[],
    at?: Readonly<Record<string, string>>,
  ): Promise<{ root: string }>
  ensureWorktree(runId: string, repos: readonly RepoRef[]): Promise<WorktreeResult>
  snapshotSession(runId: string, repo: RepoRef, last: SessionSnapshot | null): Promise<SessionSave>
  restoreSession(runId: string, repo: RepoRef, snapshot: SessionSnapshot): Promise<{ ok: true }>
  restoreLostSession(
    runId: string,
    repo: RepoRef,
    snapshot: SessionSnapshot,
  ): Promise<{ restored: boolean }>
  changeset(runId: string, repoName: string, baseBranch?: string): Promise<ChangesetResult>
  layerChangeset(
    runId: string,
    repoName: string,
    input: LayerChangesetInput,
  ): Promise<ChangesetResult>
  stackStatus(runId: string, repoName: string, defaultBranch: string): Promise<StackStatus>
  sealLayer(runId: string, repoName: string, message: string): Promise<SealLayerResult>
  newLayer(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult>
  newStack(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult>
  checkoutLayer(
    runId: string,
    repoName: string,
    address: LayerAddress,
    defaultBranch: string,
  ): Promise<StackStatus>
  checkoutRef(runId: string, repo: RepoRef, ref: CheckoutRefInput): Promise<{ root: string }>
  readFile(
    path: string,
    cwd?: string,
  ): Promise<{ content: string; missing?: false } | { content: null; missing: true; error: string }>
  readWorktreeFile(runId: string, path: string): Promise<WorktreeFile>
  writeWorktreeFile(runId: string, path: string, content: string): Promise<WorktreeWrite>
  writeFile(path: string, content: string, cwd?: string): Promise<{ ok: true }>
  readBytes(
    path: string,
    maxBytes: number,
    cwd?: string,
  ): Promise<{ bytes: Uint8Array | null; size: number | null }>
  writeBytes(path: string, content: Uint8Array, cwd?: string): Promise<{ ok: true }>
  /** Replaces one of Shuttle's own directories under `/workspace/.shuttle/` with `files`. */
  placeFiles(root: string, files: readonly PlacedFile[]): Promise<{ ok: true }>
  editFile(
    path: string,
    oldText: string,
    newText: string,
    cwd?: string,
  ): Promise<{ ok: true; replacements: number }>
  grep(pattern: string, path?: string, cwd?: string): Promise<{ matches: string }>
  listFiles(root: string): Promise<{ files: string[] }>
  exec(
    command: string,
    options?: ExecOptions,
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>
  runSetup(runId: string, request: SetupRequest): Promise<SetupResult>
  gitDiff(cwd?: string): Promise<{ diff: string }>
  workspaceSummary(runId: string, repos: readonly SummaryRepo[]): Promise<WorkspaceSummary>
  fileDiff(runId: string, repo: SummaryRepo, path: string): Promise<{ diff: string }>
  baseFile(
    runId: string,
    repo: SummaryRepo,
    path: string,
    version?: 'base' | 'head',
  ): Promise<{ content: string | null }>
  adoptStray(
    runId: string,
    repoName: string,
    stray: string,
  ): Promise<{ ok: boolean; error?: string }>
  kill(execId: string): Promise<{ stopped: boolean }>
  getMode(): Promise<{ mode: 'memory' | 'container' }>
  isAwake(): Promise<{ awake: boolean }>
  describe(): Promise<SandboxMachineInfo>
  disconnect(): Promise<{ ok: true }>
  sessionsOnDisk(): Promise<{ sessions: SessionOnDisk[]; seen: string }>
  stop(): Promise<{ stopped: boolean }>
  destroy(seen?: string): Promise<{ outcome: SandboxDestroyed }>
  isDeletable(): Promise<{ deletable: boolean }>
  hasWorktrees(runId: string, repos: readonly WorktreeAsked[]): Promise<{ here: boolean }>
  leftBehind(runId: string, repo: RepoRef, moved: boolean): Promise<{ left: string[] }>
  unsavedOnDisk(latest: readonly string[]): Promise<{ repositories: UnsavedRepository[] }>
  isBusy(): Promise<{ busy: boolean }>
  startAgentRun(input: AgentRunInput): Promise<{ started: boolean }>
  readAgentEvents(runKey: string, offset: number): Promise<AgentEventsPage>
  agentRunState(runKey: string): Promise<{ state: AgentRunState }>
  peekAgentRunState(runKey: string): Promise<{ state: AgentRunState | 'asleep' }>
  readAgentLog(runKey: string): Promise<{ log: string }>
  stopAgentRun(runKey: string): Promise<{ ok: true }>
  sendAgentInput(runKey: string, text: string): Promise<{ ok: true }>
  sendBrowserAnswer(
    runKey: string,
    requestId: string,
    answer: string,
  ): Promise<{ delivered: boolean }>
  sendAgentSteer(runKey: string, steer: BridgeSteer): Promise<{ written: boolean }>
  sendAskAnswer(
    runKey: string,
    questionId: string,
    answer: BridgeAskAnswer,
  ): Promise<{ delivered: boolean }>
  sendPlanAnswer(
    runKey: string,
    planId: string,
    answer: BridgePlanAnswer,
  ): Promise<{ delivered: boolean }>
  collectAgentFiles(
    paths: readonly string[],
    ownHomeOf?: string,
  ): Promise<{ files: Record<string, string> }>
  removeAgentHome(runKey: string): Promise<{ ok: true }>
  sweepAgentHomes(): Promise<{ ok: true }>
  listAgentModels(harness: string): Promise<{ models: unknown[] }>
  fetch(request: Request): Promise<Response>
}

/**
 * What came of saving a session's work on one repository. Nothing is saved when the sandbox has no
 * worktree of it (`absent`), or has one the session's earlier save was never restored to (`fresh`).
 */
export type SessionSave =
  | { readonly snapshot: SessionSnapshot }
  | { readonly snapshot: null; readonly why: 'absent' | 'fresh' }

/** What came of asking for a sandbox's machine to be deleted. */
export type SandboxDestroyed = 'deleted' | 'in-use' | 'kept'

/** The binding a host gives the sandbox package: the Durable Object namespace of `SessionSandbox`. */
export interface SandboxBindingEnv {
  readonly SANDBOX: DurableObjectNamespace<SessionSandbox>
}

export function sandboxStub(env: SandboxBindingEnv, sandboxName: string): SessionSandboxStub {
  return env.SANDBOX.getByName(sandboxName)
}
