import { gitAuthEnv } from '@shuttle/git/git-auth'

import { CheckoutError, checkoutRepos } from './checkout'
import type { SandboxEnv } from './env'
import {
  readSetupResult,
  SETUP_TIMEOUT_MS,
  setupMarkerDir,
  setupMarkerPath,
  setupNote,
  type SetupRequest,
  type SetupResult,
} from './environment'
import { NOTHING_TO_STOP, shellQuote, stopArgv, stoppableBashArgv } from './exec-argv'
import { FileTurns } from './file-turns'
import type { SandboxHost } from './host'
import { isDemoRepo } from './names'
import { parentDirectory } from './paths'
import { repoAccess, repoUrls } from './repo-access'
import { unsavedWorktreeRef } from './session-sync'
import {
  BASE_CONFIG_KEY,
  LAYER_CONFIG_KEY,
  mergedBaseCommand,
  PARENT_CONFIG_KEY,
  REVIEW_BASE_CONFIG_KEY,
} from './stack'
import { StackWorkspaceOps } from './stack-ops'
import { nonEmpty, orElse } from './text'
import {
  repoCheckoutPath,
  resolvePath,
  worktreeRepoPath,
  worktreeRoot,
  type ChangesetFile,
  type ChangesetResult,
  type CheckoutRefInput,
  type ExecOptions,
  type ExecResult,
  type LayerAddress,
  type LayerChangesetInput,
  type RepoRef,
  type NewLayerResult,
  type SealLayerResult,
  type StackStatus,
  type Workspace,
  type WorktreeResult,
} from './workspace'
import { GIT_IGNORING, IGNORE_SETUP, NEVER_WORK } from './workspace-summary'

const DEFAULT_EXEC_TIMEOUT_MS = 120_000
const MAX_EXEC_TIMEOUT_MS = 600_000
const GREP_TIMEOUT_MS = 30_000
const OUTPUT_CAP_BYTES = 32 * 1024
const INTERNAL_OUTPUT_CAP_BYTES = 4 * 1024 * 1024

/**
 * Records the commit a session branch started from. `--verify` makes an unborn HEAD fail here:
 * plain `rev-parse HEAD` prints the word "HEAD" in that case, which would be stored as the base.
 */
function recordBaseCommand(worktree: string, branch: string): string {
  const key = `branch.${branch}.${BASE_CONFIG_KEY}`
  return `base=$(git -C ${shellQuote(worktree)} rev-parse --verify HEAD) && git -C ${shellQuote(worktree)} config ${shellQuote(key)} "$base"`
}

/**
 * Shell that makes `target` the session's worktree of the repository cloned at `source`, on
 * `branch` at the commit `sha`, replacing any worktree already there. `baseSha` is fetched too
 * when given and recorded as what the branch's changes are measured from, so the session's
 * changes are the pull request's; failing to fetch it is not an error. The credential is given
 * to the script's environment (`gitAuthEnv`), never written into it.
 */
export function checkoutRefScript(input: {
  readonly source: string
  readonly target: string
  readonly branch: string
  readonly cloneUrl: string
  readonly sha: string
  readonly baseSha?: string
}): string {
  const source = shellQuote(input.source)
  const target = shellQuote(input.target)
  const fetch = `git -C ${source} fetch --depth 1 origin`
  const baseSha = nonEmpty(input.baseSha)

  return [
    `mkdir -p "$(dirname ${source})" "$(dirname ${target})"`,
    `if [ ! -d ${source}/.git ]; then git clone --depth 1 ${shellQuote(input.cloneUrl)} ${source}; fi`,
    `${fetch} ${shellQuote(input.sha)}`,
    ...(baseSha === undefined ? [] : [`{ ${fetch} ${shellQuote(baseSha)} || true; }`]),
    `if [ -d ${target} ]; then git -C ${source} worktree remove --force ${target} || rm -rf ${target}; fi`,
    `git -C ${source} worktree prune`,
    `git -C ${source} worktree add -B ${shellQuote(input.branch)} ${target} ${shellQuote(input.sha)}`,
    recordBaseCommand(input.target, input.branch),
    `parent=$(git -C ${source} symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')`,
    `{ [ -n "$parent" ] || parent=$(git -C ${source} rev-parse --abbrev-ref HEAD); }`,
    `git -C ${target} config ${shellQuote(`branch.${input.branch}.${LAYER_CONFIG_KEY}`)} 1`,
    `git -C ${target} config ${shellQuote(`branch.${input.branch}.${PARENT_CONFIG_KEY}`)} "$parent"`,
    // With the base here, what the session shows as changed is what the pull request changes.
    ...(baseSha === undefined
      ? []
      : [
          `if git -C ${target} cat-file -e ${shellQuote(`${baseSha}^{commit}`)} 2>/dev/null; then ${[
            REVIEW_BASE_CONFIG_KEY,
            BASE_CONFIG_KEY,
          ]
            .map(
              (key) =>
                `git -C ${target} config ${shellQuote(`branch.${input.branch}.${key}`)} ${shellQuote(baseSha)}`,
            )
            .join(' && ')}; fi`,
        ]),
  ].join(' && ')
}

/** What a command stopped before it was sent exits with: as one ended by `SIGTERM` does. */
const STOPPED_EXIT = 143

/**
 * Real Linux workspace on a `SandboxHost`: a Durable Object container or a Daytona sandbox.
 */
export class ContainerWorkspace implements Workspace {
  /**
   * Commands under way, by the id a caller stops them with: one sandbox serves every worker in a
   * session, so stopping names one command. `sent` is false until the host has been given it.
   */
  private readonly running = new Map<string, { sent: boolean; stopped: boolean }>()
  private readonly turns = new FileTurns()

  constructor(
    /** The host to run on, started if it has to be. Asked for on every operation. */
    private readonly host: () => Promise<SandboxHost>,
    private readonly env: SandboxEnv,
  ) {}

  async ensureRepos(
    runId: string,
    repos: readonly RepoRef[],
    at: Readonly<Record<string, string>> = {},
  ): Promise<{ root: string }> {
    const host = await this.host()
    await host.mkdir('/workspace/repos')

    const real = repos.filter((repo) => !isDemoRepo(repo))

    if (real.length === 0) {
      await this.seedDemoRepo(host)
      return { root: '/workspace' }
    }

    for (const repo of real) {
      const access = await repoAccess(this.env, runId, repo)
      const sha = at[repo.id]

      try {
        await checkoutRepos(
          host,
          [
            {
              url: access.url,
              headers: access.headers,
              // The default branch's name points at the commit, so the session's branch starts there.
              branch: repo.defaultBranch,
              commit: sha ?? null,
              path: repo.dir,
              depth: 'shallow',
              submodules: false,
              lfs: false,
              formerUrls: await repoUrls(this.env, runId, repo),
            },
          ],
          { root: '/workspace/repos', timeoutMs: MAX_EXEC_TIMEOUT_MS },
        )
      } catch (cause) {
        if (cause instanceof CheckoutError && cause.missingCommit !== null) {
          throw new Error(`${repo.label} has no commit ${cause.missingCommit}`, { cause })
        }

        throw cause
      }
    }

    return { root: '/workspace' }
  }

  async ensureWorktree(runId: string, repos: readonly RepoRef[]): Promise<WorktreeResult> {
    const host = await this.host()
    const root = worktreeRoot(runId)

    await this.execWithTimeout(`mkdir -p ${shellQuote(root)}`, { timeoutMs: GREP_TIMEOUT_MS }, host)

    // Only the session's own repositories: a sandbox shared by sessions holds others too.
    const names = repos.length === 0 ? ['demo'] : repos.map((repo) => repo.dir)

    const repoDirs: { name: string; root: string }[] = []

    for (const name of names) {
      const target = worktreeRepoPath(runId, name)
      repoDirs.push({ name, root: target })
      const branch = `shuttle/${runId}/${name}`
      const source = repoCheckoutPath(name)

      // Shared per session: later workers must not clobber an existing worktree.
      // The branch starts from an explicit commit. Without one, git cuts an empty orphan
      // branch when the source has no HEAD yet, and nothing built on it can become a PR.
      const created = await this.execWithTimeout(
        [
          `if [ ! -d ${shellQuote(target)} ]; then`,
          `  if [ -d ${shellQuote(source)}/.git ]; then`,
          `    start=$(git -C ${shellQuote(source)} rev-parse --verify 'HEAD^{commit}') &&`,
          `    git -C ${shellQuote(source)} update-ref ${shellQuote(unsavedWorktreeRef(runId, name))} "$start" &&`,
          `    git -C ${shellQuote(source)} worktree add -B ${shellQuote(branch)} ${shellQuote(target)} "$start" &&`,
          `    ${recordBaseCommand(target, branch)} &&`,
          `    parent=$(git -C ${shellQuote(source)} symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##') &&`,
          `    { [ -n "$parent" ] || parent=$(git -C ${shellQuote(source)} rev-parse --abbrev-ref HEAD); } &&`,
          `    git -C ${shellQuote(target)} config ${shellQuote(`branch.${branch}.${LAYER_CONFIG_KEY}`)} 1 &&`,
          `    git -C ${shellQuote(target)} config ${shellQuote(`branch.${branch}.${PARENT_CONFIG_KEY}`)} "$parent";`,
          `  else`,
          `    mkdir -p ${shellQuote(root)} && cp -R ${shellQuote(source)}/. ${shellQuote(target)};`,
          `  fi`,
          `fi`,
        ].join(' '),
        { timeoutMs: GREP_TIMEOUT_MS },
        host,
      )

      if (created.exitCode !== 0) {
        throw new Error(
          `Could not create the session worktree for ${name}: ${orElse(created.stderr.trim(), `exit ${created.exitCode}`)}`,
        )
      }
    }

    return { root, repoDirs }
  }

  async changeset(runId: string, repoName: string, baseBranch?: string): Promise<ChangesetResult> {
    const cwd = worktreeRepoPath(runId, repoName)

    // The base must be a commit GitHub already has, so local agent commits stay in the
    // diff. Sessions record it at worktree creation; older ones fall back to merge-base.
    const fallbacks =
      baseBranch !== undefined && baseBranch !== ''
        ? [`refs/remotes/origin/${baseBranch}`, `refs/heads/${baseBranch}`].map(
            (ref) => `git merge-base HEAD ${shellQuote(ref)} 2>/dev/null`,
          )
        : []

    const baseResult = await this.exec(
      [
        `git config --get "branch.$(git rev-parse --abbrev-ref HEAD).${BASE_CONFIG_KEY}"`,
        ...fallbacks,
        'git rev-parse HEAD',
      ].join(' || '),
      { cwd, timeoutMs: GREP_TIMEOUT_MS },
    )

    const recordedSha = baseResult.stdout.trim().split('\n')[0] ?? ''

    if (baseResult.exitCode !== 0 || recordedSha === '') {
      throw new Error(orElse(baseResult.stderr.trim(), `Failed to resolve a base commit in ${cwd}`))
    }

    const merged =
      baseBranch === undefined || baseBranch === ''
        ? ''
        : (
            await this.exec(mergedBaseCommand(recordedSha, 'HEAD', baseBranch), {
              cwd,
              timeoutMs: GREP_TIMEOUT_MS,
            })
          ).stdout.trim()

    const baseSha = orElse(merged, recordedSha)

    const [diff, untracked] = await Promise.all([
      this.exec(`git diff --name-status --no-renames -z ${shellQuote(baseSha)}`, {
        cwd,
        timeoutMs: GREP_TIMEOUT_MS,
        maxOutputBytes: INTERNAL_OUTPUT_CAP_BYTES,
      }),
      // Plain `git status` collapses a new directory to `dir/`; list every file instead, while
      // still excluding installed dependencies and build outputs (`NEVER_WORK`) even when a
      // repository has no `.gitignore` yet.
      this.exec(
        `${IGNORE_SETUP}; ${GIT_IGNORING} ls-files --others --exclude-standard -z; status=$?; rm -f "$ignore"; exit $status`,
        {
          cwd,
          timeoutMs: GREP_TIMEOUT_MS,
          maxOutputBytes: INTERNAL_OUTPUT_CAP_BYTES,
        },
      ),
    ])

    if (diff.exitCode !== 0) {
      throw new Error(orElse(diff.stderr.trim(), `git diff failed in ${cwd}`))
    }

    if (untracked.exitCode !== 0) {
      throw new Error(orElse(untracked.stderr.trim(), `git ls-files failed in ${cwd}`))
    }

    const files: ChangesetFile[] = []
    const diffTokens = diff.stdout.split('\0').filter(Boolean)

    for (let index = 0; index + 1 < diffTokens.length; index += 2) {
      const code = diffTokens[index]
      const path = diffTokens[index + 1]

      if (code === undefined || path === undefined) {
        continue
      }

      if (code.startsWith('D')) {
        files.push({ path, status: 'deleted', content: null })
        continue
      }

      files.push({
        path,
        status: code.startsWith('A') ? 'added' : 'modified',
        content: await this.readFile(path, cwd),
      })
    }

    for (const path of untracked.stdout.split('\0').filter(Boolean)) {
      files.push({ path, status: 'added', content: await this.readFile(path, cwd) })
    }

    return { baseSha, files }
  }

  private stackOps(): StackWorkspaceOps {
    return new StackWorkspaceOps({
      exec: (command, options) => this.exec(command, options),
      ensureGitIdentity: (cwd) => this.ensureGitIdentity(cwd),
    })
  }

  async layerChangeset(
    runId: string,
    repoName: string,
    input: LayerChangesetInput,
  ): Promise<ChangesetResult> {
    return this.stackOps().layerChangeset(runId, repoName, input)
  }

  async stackStatus(runId: string, repoName: string, defaultBranch: string): Promise<StackStatus> {
    return this.stackOps().stackStatus(runId, repoName, defaultBranch)
  }

  async sealLayer(runId: string, repoName: string, message: string): Promise<SealLayerResult> {
    return this.stackOps().sealLayer(runId, repoName, message)
  }

  async newLayer(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult> {
    return this.stackOps().newLayer(runId, repoName, defaultBranch)
  }

  async newStack(runId: string, repoName: string, defaultBranch: string): Promise<NewLayerResult> {
    return this.stackOps().newStack(runId, repoName, defaultBranch)
  }

  async checkoutLayer(
    runId: string,
    repoName: string,
    address: LayerAddress,
    defaultBranch: string,
  ): Promise<StackStatus> {
    return this.stackOps().checkoutLayer(runId, repoName, address, defaultBranch)
  }

  private async ensureGitIdentity(cwd: string): Promise<void> {
    await this.exec(
      ['git config user.email shuttle@local', 'git config user.name Shuttle'].join(' && '),
      { cwd, timeoutMs: GREP_TIMEOUT_MS },
    )
  }

  async checkoutRef(
    runId: string,
    repo: RepoRef,
    ref: CheckoutRefInput,
  ): Promise<{ root: string }> {
    const host = await this.host()
    const access = await repoAccess(this.env, runId, repo)
    const source = repoCheckoutPath(repo.dir)
    const target = worktreeRepoPath(runId, repo.dir)
    const branch = ref.branch ?? `shuttle/${runId}/${repo.dir}`

    const checkedOut = await this.execWithTimeout(
      checkoutRefScript({
        source,
        target,
        branch,
        cloneUrl: access.url,
        sha: ref.sha,
        baseSha: nonEmpty(ref.baseSha),
      }),
      { timeoutMs: DEFAULT_EXEC_TIMEOUT_MS, env: gitAuthEnv([access]) },
      host,
    )

    if (checkedOut.exitCode !== 0) {
      throw new Error(
        `Could not check out ${ref.sha} of ${repo.label}: ${orElse(checkedOut.stderr.trim(), `exit ${checkedOut.exitCode}`)}`,
      )
    }

    return { root: target }
  }

  async readFile(path: string, cwd?: string): Promise<string> {
    return (await this.host()).readFile(resolvePath(path, cwd))
  }

  async writeFile(path: string, content: string, cwd?: string): Promise<void> {
    const resolved = resolvePath(path, cwd)

    await this.turns.take(resolved, async () => {
      const host = await this.host()
      const parent = parentDirectory(resolved)

      // Match memory-workspace behavior: creating a file implies creating parents.
      if (parent !== null) {
        await host.mkdir(parent)
      }

      await host.writeFile(resolved, content)
    })
  }

  async readBytes(path: string, cwd?: string): Promise<Uint8Array> {
    return (await this.host()).readBytes(resolvePath(path, cwd))
  }

  async writeBytes(path: string, content: Uint8Array, cwd?: string): Promise<void> {
    const resolved = resolvePath(path, cwd)

    await this.turns.take(resolved, async () => {
      const host = await this.host()
      const parent = parentDirectory(resolved)

      if (parent !== null) {
        await host.mkdir(parent)
      }

      await host.writeBytes(resolved, content)
    })
  }

  async editFile(path: string, oldText: string, newText: string, cwd?: string): Promise<number> {
    const resolved = resolvePath(path, cwd)

    return this.turns.take(resolved, async () => {
      const host = await this.host()
      const current = await host.readFile(resolved)

      if (!current.includes(oldText)) {
        throw new Error(`edit_file: old_text not found in ${resolved}`)
      }

      const pieces = current.split(oldText)

      await host.writeFile(resolved, pieces.join(newText))

      return pieces.length - 1
    })
  }

  async grep(pattern: string, path?: string, cwd?: string): Promise<string> {
    const target = path ?? '.'

    const result = await this.exec(
      `rg -n --no-heading ${shellQuote(pattern)} ${shellQuote(target)} || true`,
      { cwd, timeoutMs: GREP_TIMEOUT_MS },
    )

    return result.stdout
  }

  async listFiles(root: string): Promise<string[]> {
    const pruneDirs = [
      '.git',
      ...NEVER_WORK.filter((pattern) => pattern.endsWith('/')).map((pattern) =>
        pattern.slice(0, -1),
      ),
    ]

    const pruneExpr = pruneDirs.map((dir) => `-name ${shellQuote(dir)}`).join(' -o ')

    const script = [
      `root=${shellQuote(root)}`,
      `if [ ! -d "$root" ]; then`,
      `  exit 0`,
      `fi`,
      `find "$root" \\( -type d \\( ${pruneExpr} \\) -prune \\) -o -type f -print`,
    ].join('\n')

    const result = await this.exec(script, {
      timeoutMs: GREP_TIMEOUT_MS,
      maxOutputBytes: INTERNAL_OUTPUT_CAP_BYTES,
    })

    if (result.exitCode !== 0) {
      throw new Error(
        orElse(result.stderr.trim(), `listFiles failed for ${root} (exit ${result.exitCode})`),
      )
    }

    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  }

  async exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    return this.execWithTimeout(command, options)
  }

  async runSetup(runId: string, request: SetupRequest): Promise<SetupResult> {
    const host = await this.host()
    const marker = setupMarkerPath(runId, request.dir)
    const recorded = await host.readFile(marker).then(readSetupResult, () => null)

    if (recorded !== null) {
      return recorded
    }

    // The command goes to `sh` as an argument and the values as its environment, so neither is
    // ever part of a line a shell parses with the values in it.
    const ran = await this.execWithTimeout(
      `sh -c ${shellQuote(request.command)}`,
      { cwd: worktreeRepoPath(runId, request.dir), timeoutMs: SETUP_TIMEOUT_MS, env: request.env },
      host,
    )

    const result: SetupResult = {
      status: ran.exitCode === 0 ? 'ok' : 'failed',
      exitCode: ran.exitCode,
      // What it printed last: on its output when it succeeded, on its errors when it did not.
      note:
        ran.exitCode === 0
          ? (setupNote(ran.stdout, request.env) ?? setupNote(ran.stderr, request.env))
          : (setupNote(ran.stderr, request.env) ?? setupNote(ran.stdout, request.env)),
    }

    await host.mkdir(setupMarkerDir(runId))
    await host.writeFile(marker, JSON.stringify(result))

    return result
  }

  async gitDiff(cwd?: string): Promise<string> {
    const result = await this.exec('git diff', { cwd, timeoutMs: GREP_TIMEOUT_MS })
    return result.stdout
  }

  busy(): boolean {
    return this.running.size > 0
  }

  async kill(execId: string): Promise<boolean> {
    const command = this.running.get(execId)

    if (command === undefined) {
      return false
    }

    command.stopped = true

    // Its machine is still being started. It is never sent there now.
    if (!command.sent) {
      return true
    }

    const host = await this.host()
    const stopping = await (await host.exec(stopArgv(execId))).output()

    if (stopping.exitCode === 0) {
      return true
    }

    if (stopping.exitCode === NOTHING_TO_STOP && !this.running.has(execId)) {
      return false
    }

    throw new Error(
      `the command could not be stopped: ${orElse(new TextDecoder().decode(stopping.stderr).trim(), 'its process was not found')}`,
    )
  }

  private async seedDemoRepo(host: SandboxHost): Promise<void> {
    // Only an empty sandbox gets the demo repo. Once any repository is checked out here,
    // seeding again would write over files in a linked repository that is also named "demo".
    const existing = await this.execWithTimeout(
      'ls -A /workspace/repos 2>/dev/null | head -1',
      { timeoutMs: GREP_TIMEOUT_MS },
      host,
    )

    if (existing.stdout.trim() !== '') {
      return
    }

    await host.mkdir('/workspace/repos/demo')
    await host.writeFile('/workspace/repos/demo/README.md', '# Shuttle workspace\n')

    // One command per line: joining these with `&&` puts one straight after `then`, which the
    // shell rejects, and the demo directory is then left without a repository.
    const seeded = await this.execWithTimeout(
      [
        'set -e',
        'cd /workspace/repos/demo',
        'if [ ! -d .git ]; then',
        '  git init -q -b main',
        '  git config user.email shuttle@local',
        '  git config user.name Shuttle',
        '  git add README.md',
        '  git commit -q -m "Initial commit"',
        'fi',
      ].join('\n'),
      { timeoutMs: GREP_TIMEOUT_MS },
      host,
    )

    if (seeded.exitCode !== 0) {
      throw new Error(
        `Could not seed the demo repository: ${orElse(seeded.stderr.trim(), `exit ${seeded.exitCode}`)}`,
      )
    }
  }

  /** Runs a command, on `host` when the caller has it already. */
  private async execWithTimeout(
    command: string,
    options?: ExecOptions,
    host?: SandboxHost,
  ): Promise<ExecResult> {
    const timeoutMs = Math.min(
      Math.max(1, options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS),
      MAX_EXEC_TIMEOUT_MS,
    )

    const execId = options?.execId ?? crypto.randomUUID()
    const state = { sent: false, stopped: false }

    // Before the host is asked for: starting a machine takes a while, and the command can be
    // stopped meanwhile.
    this.running.set(execId, state)

    try {
      const machine = host ?? (await this.host())

      if (state.stopped) {
        return { stdout: '', stderr: 'Stopped before it started\n', exitCode: STOPPED_EXIT }
      }

      state.sent = true

      return await this.runTimed(command, options, machine, timeoutMs, execId)
    } finally {
      this.running.delete(execId)
    }
  }

  private async runTimed(
    command: string,
    options: ExecOptions | undefined,
    host: SandboxHost,
    timeoutMs: number,
    execId: string,
  ): Promise<ExecResult> {
    const timeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000))

    const process = await host.exec(stoppableBashArgv(execId, command, timeoutSeconds), {
      cwd: nonEmpty(options?.cwd),
      env: options?.env,
    })

    return new Promise<ExecResult>((resolve) => {
      const timer = setTimeout(() => {
        this.kill(execId).catch((cause: unknown) => {
          console.warn(
            `A command that ran past its limit may still be running: ${cause instanceof Error ? cause.message : String(cause)}`,
          )
        })

        resolve({
          stdout: '',
          stderr:
            `Command timed out after ${timeoutSeconds}s (exit 124). ` +
            'For long-running servers use: (set -m; nohup <cmd> > log 2>&1 < /dev/null &)\n',
          exitCode: 124,
        })
      }, timeoutMs + 5_000)

      const maxBytes = options?.maxOutputBytes ?? OUTPUT_CAP_BYTES

      // Shuttle's own commands read exact bytes back, and say so with a cap of their own.
      const shown = (bytes: ArrayBuffer) => {
        const text = new TextDecoder().decode(bytes)

        return options?.maxOutputBytes === undefined ? withoutBinary(text) : text
      }

      process.output().then(
        (output) => {
          clearTimeout(timer)

          resolve({
            stdout: truncateOutput(shown(output.stdout), maxBytes),
            stderr: truncateOutput(shown(output.stderr), maxBytes),
            exitCode: output.exitCode,
          })
        },
        (cause: unknown) => {
          clearTimeout(timer)

          resolve({
            stdout: '',
            stderr: `${cause instanceof Error ? cause.message : String(cause)}\n`,
            exitCode: 1,
          })
        },
      )
    })
  }
}

/** A character no terminal shows: a control character, or what stands for a byte that is not text. */
const isUnprintable = (code: number) =>
  (code < 32 && code !== 9 && code !== 13 && code !== 27) || code === 127 || code === 0xfffd

/** The share of a line that is unprintable from which the line is binary data and not text. */
const BINARY_SHARE = 0.1

/** How many lines of text in a row end a stretch of binary data, which has a few of its own. */
const TEXT_LINES_AFTER_BINARY = 5

const isBinary = (line: string) => {
  let unprintable = 0

  for (let at = 0; at < line.length; at += 1) {
    unprintable += isUnprintable(line.charCodeAt(at)) ? 1 : 0
  }

  return unprintable > line.length * BINARY_SHARE
}

/**
 * An agent's command output with its binary data named and not shown, such as the first lines of
 * a compiled program. It tells a model nothing, and each of its bytes takes up to six characters
 * in the conversation, so the output cap alone lets through enough to fill it. The text before
 * and after it is kept.
 */
export const withoutBinary = (text: string): string => {
  const kept: string[] = []
  let hidden = 0
  // Lines of text since the last binary one: part of the data, unless enough of them follow.
  let since: string[] = []

  const end = () => {
    if (hidden > 0) {
      kept.push(`[binary data, not shown: ${hidden} characters]`)
    }

    kept.push(...since)
    hidden = 0
    since = []
  }

  for (const line of text.split('\n')) {
    if (isBinary(line)) {
      hidden += since.reduce((sum, one) => sum + one.length, line.length)
      since = []
    } else if (hidden === 0) {
      kept.push(line)
    } else {
      since.push(line)

      if (since.length === TEXT_LINES_AFTER_BINARY) {
        end()
      }
    }
  }

  end()

  return kept.join('\n')
}

function truncateOutput(text: string, maxBytes: number): string {
  if (text.length <= maxBytes) {
    return text
  }

  return `${text.slice(0, maxBytes)}\n...[truncated]\n`
}
