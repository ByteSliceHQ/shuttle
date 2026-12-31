import { SandboxFileError } from '@cloudflare/sandbox'
import { DurableObject } from 'cloudflare:workers'

import type { BridgeAskAnswer, BridgePlanAnswer, BridgeSteer } from '../bridge/protocol'
import {
  agentRunState,
  collectAgentFiles,
  liveAgentRuns,
  removeAgentHome,
  sweepAgentHomes,
  listAgentModels,
  readAgentEvents,
  readAgentLog,
  sendAgentInput,
  sendAgentSteer,
  sendAskAnswer,
  sendPlanAnswer,
  sendBrowserAnswer,
  startAgentRun,
  stopAgentRun,
  type AgentEventsPage,
  type AgentRunContainer,
  type AgentRunInput,
  type AgentRunState,
} from './agent-runs'
import type { SandboxEnv } from './env'
import type { SetupRequest, SetupResult } from './environment'
import { shellQuote } from './exec-argv'
import type { SandboxHost } from './host'
import { isDemoRepo, userOfSandbox } from './names'
import { placeFiles } from './place-files'
import { parsePreviewHost } from './preview-host'
import { openSandbox } from './providers/registry'
import type { SandboxMachine, SandboxMachineInfo } from './providers/types'
import { NoSessionStoreError, sessionRemote } from './repo-access'
import {
  hasWorktrees,
  leftBehind,
  restoreSession,
  snapshotSession,
  worktreeState,
  type SessionSnapshot,
  type WorktreeAsked,
} from './session-sync'
import { sessionsOnDisk, type SessionOnDisk } from './sessions-on-disk'
import type { PlacedFile } from './skills'
import type { SandboxDestroyed, SessionSave } from './stub'
import { unsavedOnDisk, type UnsavedRepository } from './unsaved-on-disk'
import { resolvePath, worktreeRepoPath } from './workspace'
import type {
  ChangesetResult,
  CheckoutRefInput,
  ExecOptions,
  ExecResult,
  LayerAddress,
  LayerChangesetInput,
  RepoRef,
  NewLayerResult,
  SealLayerResult,
  StackStatus,
  Workspace,
  WorktreeResult,
} from './workspace'
import {
  adoptStrayScript,
  baseFileScript,
  fileDiffScript,
  isAdoptable,
  parseWorkspaceSummary,
  workspaceSummaryScript,
  type SummaryRepo,
  type WorkspaceSummary,
} from './workspace-summary'
import {
  isMissingFile,
  readWorktreeFile,
  writeWorktreeFile,
  type WorktreeFile,
  type WorktreeWrite,
} from './worktree-file'

/**
 * One sandbox Durable Object per place a session can work: a workspace folder
 * (`folder:<folderId>`), a person's cloud sandbox (`user:<orgId>:<userId>`) or one of their own
 * machines (`local:<orgId>:<userId>:<deviceId>`). Legacy sessions may still use a run id.
 *
 * What the sandbox runs on is its provider's business (see `providers/`). This object is the
 * same for all of them: it serializes setup, answers the RPC surface in `env.ts`, and moves a
 * session's work in and out through its git store.
 */

/** Longest a look at the session's files may take, in milliseconds. */
const SUMMARY_TIMEOUT_MS = 30_000

export class SessionSandbox<Env extends SandboxEnv = SandboxEnv> extends DurableObject<Env> {
  private readonly machine: SandboxMachine
  private preparedRepos = false

  /**
   * Repository and worktree setup run one at a time. Tool calls arrive concurrently, and a
   * worktree cut while a clone is still running starts from a repository with no HEAD.
   */
  private setup: Promise<unknown> = Promise.resolve()

  /** The deletion of the machine that is under way. Nothing is prepared or written until it ends. */
  private deleting: Promise<unknown> | null = null

  /**
   * Counts what was prepared or written here since this object started, which `began` names. The
   * two together say whether anything has been since an earlier look (`sessionsOnDisk`).
   */
  private uses = 0
  private readonly began = crypto.randomUUID()

  /** The environment the sandbox works in: its own, with what the host supplies. */
  private readonly hosted: SandboxEnv

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.hosted = this.environment(env)
    this.machine = openSandbox({ ctx, env: this.hosted, name: ctx.id.name ?? 'unnamed' })
  }

  /**
   * What a host adds to the sandbox's environment, as a run's host does with its ports: a
   * host that mints tokens itself supplies `GIT_ACCESS` and `STORE` here (and
   * `SNAPSHOT_SOURCE` for a sandbox with no machine), so the sandbox clones and pushes without
   * Shuttle's own keys. Called once, while the object is being built.
   */
  protected environment(env: Env): SandboxEnv {
    return env
  }

  /** The machine this sandbox runs on. Not available for a sandbox kept in memory. */
  private host(): Promise<SandboxHost> {
    return this.machine.host()
  }

  private workspace(): Promise<Workspace> {
    return this.machine.workspace()
  }

  /** What is asked before anything that may change the disk. */
  private async use(): Promise<void> {
    await this.deleting?.catch(() => {})
    this.uses += 1
  }

  /** The workspace, to change something in it. */
  private async writable(): Promise<Workspace> {
    await this.use()

    return this.workspace()
  }

  /** Runs `task`, which prepares the sandbox for a session, after any before it. */
  private async prepare<T>(task: () => Promise<T>): Promise<T> {
    await this.use()

    return this.serializeSetup(task)
  }

  private serializeSetup<T>(task: () => Promise<T>): Promise<T> {
    const run = this.setup.then(task, task)

    this.setup = run.catch(() => undefined)

    return run
  }

  /**
   * Checks out each of a run's repositories, read from where it lives on tokens asked for on the
   * run's behalf. `at`, per `RepoRef` id, is the commit to start from.
   */
  async ensureRepos(
    runId: string,
    repos: readonly RepoRef[],
    at?: Readonly<Record<string, string>>,
  ): Promise<{ root: string }> {
    return this.prepare(async () => {
      const result = await (await this.workspace()).ensureRepos(runId, repos, at)
      this.preparedRepos = true
      return result
    })
  }

  /** Makes the run's worktree of each of its repositories, and of nothing else. */
  async ensureWorktree(runId: string, repos: readonly RepoRef[]): Promise<WorktreeResult> {
    return this.prepare(async () => {
      const workspace = await this.workspace()

      if (!this.preparedRepos) {
        await workspace.ensureRepos(runId, repos)
        this.preparedRepos = true
      }

      return workspace.ensureWorktree(runId, repos)
    })
  }

  async changeset(runId: string, repoName: string, baseBranch?: string): Promise<ChangesetResult> {
    return (await this.workspace()).changeset(runId, repoName, baseBranch)
  }

  async layerChangeset(
    runId: string,
    repoName: string,
    input: LayerChangesetInput,
  ): Promise<ChangesetResult> {
    return (await this.workspace()).layerChangeset(runId, repoName, input)
  }

  async stackStatus(runId: string, repoName: string, defaultBranch: string): Promise<StackStatus> {
    return (await this.workspace()).stackStatus(runId, repoName, defaultBranch)
  }

  async sealLayer(runId: string, repoName: string, message: string): Promise<SealLayerResult> {
    return (await this.writable()).sealLayer(runId, repoName, message)
  }

  async newLayer(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult> {
    return (await this.writable()).newLayer(runId, repoName, defaultBranch)
  }

  async newStack(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult> {
    return (await this.writable()).newStack(runId, repoName, defaultBranch)
  }

  async checkoutLayer(
    runId: string,
    repoName: string,
    address: LayerAddress,
    defaultBranch: string,
  ): Promise<StackStatus> {
    return (await this.writable()).checkoutLayer(runId, repoName, address, defaultBranch)
  }

  async checkoutRef(
    runId: string,
    repo: RepoRef,
    ref: CheckoutRefInput,
  ): Promise<{ root: string }> {
    return this.prepare(async () => (await this.workspace()).checkoutRef(runId, repo, ref))
  }

  async readFile(
    path: string,
    cwd?: string,
  ): Promise<
    { content: string; missing?: false } | { content: null; missing: true; error: string }
  > {
    try {
      return { content: await (await this.workspace()).readFile(path, cwd) }
    } catch (cause) {
      // Missing paths are normal (stale File tabs, agent race). Return structured
      // absence instead of throwing so wrangler doesn't log Uncaught SandboxFileError.
      if (SandboxFileError.is(cause) || isMissingFile(cause)) {
        return {
          content: null,
          missing: true,
          error: cause instanceof Error ? cause.message : String(cause),
        }
      }

      throw cause
    }
  }

  /** A file of a session's worktree, for a person looking at the session. */
  async readWorktreeFile(runId: string, path: string): Promise<WorktreeFile> {
    return readWorktreeFile(await this.workspace(), this.machine.kind, runId, path)
  }

  /** Writes a file of a session's worktree, for a person editing it. */
  async writeWorktreeFile(runId: string, path: string, content: string): Promise<WorktreeWrite> {
    return writeWorktreeFile(await this.writable(), this.machine.kind, runId, path, content)
  }

  async writeFile(path: string, content: string, cwd?: string): Promise<{ ok: true }> {
    await (await this.writable()).writeFile(path, content, cwd)
    return { ok: true }
  }

  /**
   * A file's bytes, or `null` when it is missing or larger than `maxBytes`. The size is checked
   * in the sandbox first so an oversized file is never read into the Worker.
   */
  async readBytes(
    path: string,
    maxBytes: number,
    cwd?: string,
  ): Promise<{ bytes: Uint8Array | null; size: number | null }> {
    const workspace = await this.workspace()

    if (this.machine.kind !== 'memory') {
      const sized = await workspace.exec(`stat -c %s -- ${shellQuote(resolvePath(path, cwd))}`, {
        timeoutMs: 15_000,
      })

      const size = Number(sized.stdout.trim())

      if (sized.exitCode !== 0 || !Number.isFinite(size)) {
        return { bytes: null, size: null }
      }

      if (size > maxBytes) {
        return { bytes: null, size }
      }
    }

    try {
      const bytes = await workspace.readBytes(path, cwd)

      return bytes.byteLength > maxBytes
        ? { bytes: null, size: bytes.byteLength }
        : { bytes, size: bytes.byteLength }
    } catch {
      return { bytes: null, size: null }
    }
  }

  async writeBytes(path: string, content: Uint8Array, cwd?: string): Promise<{ ok: true }> {
    await (await this.writable()).writeBytes(path, content, cwd)
    return { ok: true }
  }

  /**
   * Replaces one of Shuttle's own directories with `files`, such as a session's skills. See
   * `placeFiles`.
   */
  async placeFiles(root: string, files: readonly PlacedFile[]): Promise<{ ok: true }> {
    await placeFiles(await this.writable(), this.machine.kind, root, files)
    return { ok: true }
  }

  async editFile(
    path: string,
    oldText: string,
    newText: string,
    cwd?: string,
  ): Promise<{ ok: true; replacements: number }> {
    const replacements = await (await this.writable()).editFile(path, oldText, newText, cwd)
    return { ok: true, replacements }
  }

  async grep(pattern: string, path?: string, cwd?: string): Promise<{ matches: string }> {
    return { matches: await (await this.workspace()).grep(pattern, path, cwd) }
  }

  async listFiles(root: string): Promise<{ files: string[] }> {
    return { files: await (await this.workspace()).listFiles(root) }
  }

  async exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    return (await this.writable()).exec(command, options)
  }

  /** Runs one repository's setup once for a run in this sandbox. See `Workspace.runSetup`. */
  async runSetup(runId: string, request: SetupRequest): Promise<SetupResult> {
    return this.prepare(async () => (await this.workspace()).runSetup(runId, request))
  }

  /**
   * Whether this sandbox is running right now. Asking never starts it, which is the point: a
   * caller that only wants to look uses this to decide whether to look here or at what was saved.
   */
  async isAwake(): Promise<{ awake: boolean }> {
    return { awake: await this.machine.isAwake() }
  }

  /** Whether this is a real Linux sandbox, for UI feature gates (terminal / browser). */
  async getMode(): Promise<{ mode: 'memory' | 'container' }> {
    return { mode: this.machine.kind }
  }

  /** What is known about the machine behind this sandbox, for showing to people. */
  async describe(): Promise<SandboxMachineInfo> {
    return (await this.machine.describe?.()) ?? { online: await this.machine.isAwake() }
  }

  /** Whether a command is running here right now, which a snapshot taken now would miss. */
  async isBusy(): Promise<{ busy: boolean }> {
    return { busy: (await this.workspace()).busy?.() ?? false }
  }

  /** Cuts off whatever keeps this sandbox connected from outside, such as a machine's runner. */
  async disconnect(): Promise<{ ok: true }> {
    await this.machine.disconnect?.()

    return { ok: true }
  }

  /**
   * Every session with files here, and `seen`, which `destroy` takes to refuse when anything has
   * been done here since. Starts the machine when it is stopped.
   */
  async sessionsOnDisk(): Promise<{ sessions: SessionOnDisk[]; seen: string }> {
    const seen = this.seen()

    return { sessions: await sessionsOnDisk(await this.workspace()), seen }
  }

  private seen(): string {
    return `${this.began} ${String(this.uses)}`
  }

  /**
   * Whether this sandbox's disk has the run's worktree of every one of `repos`, and for those with
   * a save, that the save was restored to it. The disk is asked each time: a provider can lose a
   * machine, and make a new one in its place, without a word.
   */
  async hasWorktrees(runId: string, repos: readonly WorktreeAsked[]): Promise<{ here: boolean }> {
    await this.use()

    if (this.machine.kind === 'memory') {
      return { here: this.preparedRepos }
    }

    return { here: await hasWorktrees(await this.host(), runId, repos) }
  }

  /**
   * Stops the machine behind this sandbox now and keeps its disk, unless an agent, a command or a
   * terminal is at work in it. One the provider stops by itself, or that is not running, is left.
   */
  async stop(): Promise<{ stopped: boolean }> {
    if (this.machine.stop === undefined || !(await this.machine.isAwake())) {
      return { stopped: false }
    }

    if ((await liveAgentRuns(await this.agentContainer())).length > 0) {
      return { stopped: false }
    }

    return { stopped: await this.machine.stop() }
  }

  /**
   * Deletes the machine behind this sandbox and its disk, sign-ins included, and checks that it is
   * gone. It does not ask whether the work on it is saved: `deleteMachine` in the engine does, and
   * nothing else should call this. `kept` is a provider that keeps its machines, and `in-use` one
   * with an agent, a command or a terminal at work in it, or that was used since `seen`.
   */
  async destroy(seen?: string): Promise<{ outcome: SandboxDestroyed }> {
    if (this.machine.destroy === undefined) {
      return { outcome: 'kept' }
    }

    if ((await liveAgentRuns(await this.agentContainer())).length > 0) {
      return { outcome: 'in-use' }
    }

    if (this.deleting !== null || (seen !== undefined && seen !== this.seen())) {
      return { outcome: 'in-use' }
    }

    // Set with nothing awaited since the check, so what comes next waits for the deletion.
    const deleting = this.machine.destroy()

    this.deleting = deleting
    this.preparedRepos = false

    try {
      return { outcome: (await deleting) ? 'deleted' : 'in-use' }
    } finally {
      this.deleting = null
    }
  }

  /**
   * Whether there is a machine behind this sandbox that `destroy` would delete. Asking never makes
   * or starts one.
   */
  async isDeletable(): Promise<{ deletable: boolean }> {
    return { deletable: (await this.machine.exists?.()) ?? false }
  }

  /** The provider's own timer, such as stopping an idle machine. */
  override async alarm(): Promise<void> {
    await this.machine.alarm?.()
  }

  /** The session's files and what it has changed, repository by repository. */
  async workspaceSummary(runId: string, repos: readonly SummaryRepo[]): Promise<WorkspaceSummary> {
    const result = await (
      await this.workspace()
    ).exec(workspaceSummaryScript(runId, repos), {
      timeoutMs: SUMMARY_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024 * 1024,
    })

    return parseWorkspaceSummary(result.stdout)
  }

  /** One file's changes, from where `repo.against` measures (the session's start), as a unified diff. */
  async fileDiff(runId: string, repo: SummaryRepo, path: string): Promise<{ diff: string }> {
    const result = await (
      await this.workspace()
    ).exec(fileDiffScript(repo.defaultBranch, path, repo.against), {
      cwd: worktreeRepoPath(runId, repo.dir),
      timeoutMs: SUMMARY_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024 * 1024,
    })

    return { diff: result.stdout }
  }

  /**
   * One file as it was where `repo.against` measures from (the session's start), or, as `head`,
   * at the commit it measures to. Null when it did not exist there.
   */
  async baseFile(
    runId: string,
    repo: SummaryRepo,
    path: string,
    version: 'base' | 'head' = 'base',
  ): Promise<{ content: string | null }> {
    const result = await (
      await this.workspace()
    ).exec(baseFileScript(repo.defaultBranch, path, repo.against, version), {
      cwd: worktreeRepoPath(runId, repo.dir),
      timeoutMs: SUMMARY_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024 * 1024,
    })

    return { content: result.exitCode === 0 ? result.stdout : null }
  }

  /** Moves something an agent left under /workspace into one of the session's repositories. */
  async adoptStray(
    runId: string,
    repoName: string,
    stray: string,
  ): Promise<{ ok: boolean; error?: string }> {
    if (!isAdoptable(stray)) {
      return { ok: false, error: `${stray} cannot be moved into the workspace` }
    }

    const result = await (
      await this.writable()
    ).exec(adoptStrayScript(stray, worktreeRepoPath(runId, repoName)))

    const reason = result.stderr.trim()

    return result.exitCode === 0
      ? { ok: true }
      : { ok: false, error: reason === '' ? 'Could not move it' : reason }
  }

  async gitDiff(cwd?: string): Promise<{ diff: string }> {
    return { diff: await (await this.workspace()).gitDiff(cwd) }
  }

  /** Stops a command by the id it was run with. Says whether there was one to stop. */
  async kill(execId: string): Promise<{ stopped: boolean }> {
    return { stopped: await (await this.workspace()).kill(execId) }
  }

  /**
   * Pushes a session's work for one repository to its refs in the git store, so another
   * sandbox can pick it up. `last` is the save of it on record, which is never replaced by a
   * worktree it was not restored to.
   */
  async snapshotSession(
    runId: string,
    repo: RepoRef,
    last: SessionSnapshot | null,
  ): Promise<SessionSave> {
    return this.serializeSetup(async () => {
      const { workspace, remote } = await this.syncEnds(runId, repo)
      const state = await worktreeState(workspace, runId, repo.dir, last)

      if (state === 'absent' || (state === 'fresh' && last !== null)) {
        return { snapshot: null, why: state }
      }

      return {
        snapshot: await snapshotSession(
          workspace,
          runId,
          repo.dir,
          remote,
          repo.defaultBranch,
          last,
        ),
      }
    })
  }

  /**
   * What the run's worktree has here that no save holds, in words. See `leftBehind`. Asked once the
   * session is saved, before the machine is deleted.
   */
  async leftBehind(runId: string, repo: RepoRef, moved: boolean): Promise<{ left: string[] }> {
    return this.serializeSetup(async () => ({
      left: await leftBehind(await this.workspace(), runId, repo.dir, moved),
    }))
  }

  /**
   * Every repository here with something no session's save holds. See `unsavedOnDisk`. Asked once
   * every session here is saved, before the machine is deleted.
   */
  async unsavedOnDisk(latest: readonly string[]): Promise<{ repositories: UnsavedRepository[] }> {
    return this.serializeSetup(async () => ({
      repositories: await unsavedOnDisk(await this.workspace(), latest),
    }))
  }

  /**
   * Restores the session's last save when this sandbox does not have the session's work: its
   * machine was deleted since, or an earlier restore did not finish. Work that is here is newer
   * than the save and is left alone.
   */
  async restoreLostSession(
    runId: string,
    repo: RepoRef,
    snapshot: SessionSnapshot,
  ): Promise<{ restored: boolean }> {
    // Looked at and restored in one step, so a second caller finds what the first one restored.
    return this.prepare(async () => {
      if ((await worktreeState(await this.workspace(), runId, repo.dir, snapshot)) === 'present') {
        return { restored: false }
      }

      await this.restoreFrom(runId, repo, snapshot)

      return { restored: true }
    })
  }

  /** Rebuilds a session's worktree for one repository from a snapshot another sandbox pushed. */
  async restoreSession(
    runId: string,
    repo: RepoRef,
    snapshot: SessionSnapshot,
  ): Promise<{ ok: true }> {
    return this.prepare(async () => {
      await this.restoreFrom(runId, repo, snapshot)

      return { ok: true }
    })
  }

  private async restoreFrom(
    runId: string,
    repo: RepoRef,
    snapshot: SessionSnapshot,
  ): Promise<void> {
    const { workspace, remote } = await this.syncEnds(runId, repo)

    // With no repository the sandbox seeds its own, which the session's branch is then
    // fetched into.
    await workspace.ensureRepos(runId, isDemoRepo(repo) ? [] : [repo])
    this.preparedRepos = true
    await restoreSession(workspace, runId, remote, snapshot)
  }

  /**
   * The workspace, and where the run's work on `repo` is kept: the repository's store, reached on
   * its `session` remote asked for on the run's behalf. Refused when the repository has none.
   */
  private async syncEnds(runId: string, repo: RepoRef) {
    const remote = await sessionRemote(this.hosted, runId, repo)

    if (!remote) {
      throw new NoSessionStoreError()
    }

    return { workspace: await this.workspace(), remote }
  }

  /** The running container for vendor agent runs. They cannot run in memory mode. */
  private async agentContainer(): Promise<AgentRunContainer> {
    return this.host()
  }

  /** Starts a vendor agent turn or sign-in. Returns at once; follow it with readAgentEvents. */
  async startAgentRun(input: AgentRunInput): Promise<{ started: boolean }> {
    await this.use()

    return startAgentRun(await this.agentContainer(), input)
  }

  async readAgentEvents(runKey: string, offset: number): Promise<AgentEventsPage> {
    return readAgentEvents(await this.agentContainer(), runKey, offset)
  }

  async agentRunState(runKey: string): Promise<{ state: AgentRunState }> {
    return { state: await agentRunState(await this.agentContainer(), runKey) }
  }

  /**
   * A run's state, only looking: a sandbox that is not running is never woken or created to
   * answer, and has no agent running (`asleep`).
   */
  async peekAgentRunState(runKey: string): Promise<{ state: AgentRunState | 'asleep' }> {
    if (!(await this.machine.isAwake())) {
      return { state: 'asleep' }
    }

    return this.agentRunState(runKey)
  }

  /** The end of a run's bridge output, for explaining a run that died. */
  async readAgentLog(runKey: string): Promise<{ log: string }> {
    return { log: await readAgentLog(await this.agentContainer(), runKey) }
  }

  async stopAgentRun(runKey: string): Promise<{ ok: true }> {
    await stopAgentRun(await this.agentContainer(), runKey)
    return { ok: true }
  }

  async sendAgentInput(runKey: string, text: string): Promise<{ ok: true }> {
    await sendAgentInput(await this.agentContainer(), runKey, text)
    return { ok: true }
  }

  /** Hands a run the first answer to its agent's browser question. */
  async sendBrowserAnswer(
    runKey: string,
    requestId: string,
    answer: string,
  ): Promise<{ delivered: boolean }> {
    return sendBrowserAnswer(await this.agentContainer(), runKey, requestId, answer)
  }

  /** Leaves a person's message for a run's agent while it works. Written once per message. */
  async sendAgentSteer(runKey: string, steer: BridgeSteer): Promise<{ written: boolean }> {
    return sendAgentSteer(await this.agentContainer(), runKey, steer)
  }

  /** Hands a run the first answer to the questions its agent asked the person. */
  async sendAskAnswer(
    runKey: string,
    questionId: string,
    answer: BridgeAskAnswer,
  ): Promise<{ delivered: boolean }> {
    return sendAskAnswer(await this.agentContainer(), runKey, questionId, answer)
  }

  /** Hands a run what the session made of a plan its agent wrote. */
  async sendPlanAnswer(
    runKey: string,
    planId: string,
    answer: BridgePlanAnswer,
  ): Promise<{ delivered: boolean }> {
    return sendPlanAnswer(await this.agentContainer(), runKey, planId, answer)
  }

  /**
   * Reads sign-in files back out, for a sandbox that is not a person's: from the home of its own
   * the run `ownHomeOf` was given, or else the sandbox's home. A person's own sandbox keeps its
   * sign-ins on its disk, and they are never read out of it.
   */
  async collectAgentFiles(
    paths: readonly string[],
    ownHomeOf?: string,
  ): Promise<{ files: Record<string, string> }> {
    // Judged by the name: on a provider where every sandbox counts as personal, a folder's
    // sandbox still belongs to no one.
    if (userOfSandbox(this.ctx.id.name ?? '') !== null) {
      throw new Error('Sign-ins in a personal sandbox stay there; Shuttle does not read them')
    }

    return {
      files: await collectAgentFiles(await this.agentContainer(), paths, { ownHomeOf }),
    }
  }

  /** Removes the homes of their own that runs which have stopped left behind. */
  async sweepAgentHomes(): Promise<{ ok: true }> {
    await sweepAgentHomes(await this.agentContainer())
    return { ok: true }
  }

  /** Removes the home of its own a run was given, with whatever sign-in it held. */
  async removeAgentHome(runKey: string): Promise<{ ok: true }> {
    await removeAgentHome(await this.agentContainer(), runKey)
    return { ok: true }
  }

  /** The models an agent reports for itself. The caller validates them. */
  async listAgentModels(harness: string): Promise<{ models: unknown[] }> {
    return { models: await listAgentModels(await this.agentContainer(), harness) }
  }

  /**
   * HTTP entry for terminal WebSockets, container port previews, and whatever else the
   * sandbox's provider answers. Preview hosts look like `p3000-<folderId>.preview.example`.
   */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const preview = parsePreviewHost(url.hostname)

    if (preview) {
      return this.machine.preview(request, preview.port)
    }

    if (url.pathname.includes('/sandbox/terminal')) {
      await this.use()

      return this.machine.terminal(request)
    }

    return (await this.machine.fetch?.(request)) ?? new Response('Not Found', { status: 404 })
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.machine.webSocketMessage?.(socket, message)
  }

  override async webSocketClose(socket: WebSocket): Promise<void> {
    await this.machine.webSocketClose?.(socket)
  }
}

/** Preferred name; class remains SessionSandbox for the existing Durable Object binding. */
export { SessionSandbox as WorkspaceSandbox }
