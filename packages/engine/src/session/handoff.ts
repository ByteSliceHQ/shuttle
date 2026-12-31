import { findRepo, readRepoRef, type RepoRef } from '@shuttle/core/repo-ref'
import type { PersistedRepo } from '@shuttle/core/workspace'
import { environmentValues, type SetupResult } from '@shuttle/sandbox/environment'
import { DEMO_REPO, sandboxCarriesWork, sandboxIsPersonal } from '@shuttle/sandbox/names'
import { isSandboxOffline } from '@shuttle/sandbox/providers/local'
import type { SessionSnapshot } from '@shuttle/sandbox/session-sync'

import { sandboxStub, type SessionSandboxStub, type EngineEnv } from '../env'
import {
  readSandboxPlacement,
  sandboxNameForSession,
  writeSandboxPlacement,
  type SandboxBinding,
  type SandboxPlacement,
} from './bind-sandbox'
import type { SessionOwner } from './session-owner'
import { placeSessionSkills } from './skills'

/**
 * Gets a session's sandbox ready for work, moving the session there first if it was last worked
 * on somewhere else.
 *
 * A session's sandbox changes when the person it is working for changes (where each person has
 * a sandbox of their own) and when someone moves it between their own machine and the cloud.
 * Either way the session's work so far (its branches and its uncommitted files) is pushed to Code
 * Storage from the sandbox it was in and rebuilt in the new one, so the next turn continues from
 * exactly where the last one stopped. Which providers the two sandboxes run on makes no
 * difference. Agent turns in a session run one at a time, so this happens between turns, never
 * under a running one.
 *
 * A session's work is also saved every time it stops working (`saveSessionWork`). That is what
 * lets a session leave a machine that is no longer reachable, such as a laptop that was closed:
 * the new sandbox is rebuilt from the last save.
 */

/** The sandbox that holds the session's worktree. */
export const SANDBOX_HOME_KEY = 'shuttle:sandbox-home'

type HandoffStorage = Pick<DurableObjectStorage, 'get' | 'put'>

type HandoffSandbox = Pick<
  SessionSandboxStub,
  | 'ensureRepos'
  | 'ensureWorktree'
  | 'checkoutRef'
  | 'snapshotSession'
  | 'restoreSession'
  | 'restoreLostSession'
  | 'hasWorktrees'
  | 'runSetup'
  | 'placeFiles'
>

/** One repository's setup as it was reported. */
export interface SetupReport extends SetupResult {
  /** The `RepoRef` id of the repository. */
  readonly repo: string
}

/**
 * Runs each repository's setup command in `sandbox`, once for the run (the sandbox remembers it),
 * with the session's environment values, asked of the host's port now and handed to the command
 * alone. A setup that fails does not stop the session: it is reported, and the session goes on.
 */
export async function runSessionSetup(
  env: Pick<EngineEnv, 'ENVIRONMENT'>,
  sandbox: Pick<HandoffSandbox, 'runSetup'>,
  runId: string,
  binding: Pick<SandboxBinding, 'repos' | 'environment'>,
): Promise<SetupReport[]> {
  const setup = binding.environment?.setup ?? []

  if (setup.length === 0) {
    return []
  }

  const values = await environmentValues(env.ENVIRONMENT, runId, binding.environment)
  const reports: SetupReport[] = []

  for (const entry of setup) {
    const repo = binding.repos.find((candidate) => candidate.id === entry.repo)

    if (repo === undefined) {
      reports.push({
        repo: entry.repo,
        status: 'skipped',
        exitCode: null,
        note: 'the session has no such repository',
      })

      continue
    }

    const result = await sandbox
      .runSetup(runId, { dir: repo.dir, command: entry.command, env: values })
      .catch((cause: unknown): SetupResult => ({
        status: 'failed',
        exitCode: null,
        note: `the setup could not be run: ${cause instanceof Error ? cause.message : String(cause)}`.slice(
          0,
          500,
        ),
      }))

    reports.push({ repo: entry.repo, ...result })
  }

  return reports
}

/** Preparations under way, by session, so concurrent tool calls share one. */
const inFlight = new Map<string, Promise<string>>()

/** Sandboxes already prepared for a session in this isolate, to skip repeating the setup. */
const prepared = new Map<string, string>()

type CarriedWork = readonly {
  readonly repo: RepoRef
  readonly snapshot: SessionSnapshot
}[]

/** The repositories a session has work in. With none linked, that is the demo repository. */
const reposWorkedOn = (repos: readonly RepoRef[]): readonly RepoRef[] =>
  repos.length > 0 ? repos : [DEMO_REPO]

/** The save of `repo` among `saved`. Saves are kept under the repository's directory. */
const saveOf = (saved: CarriedWork, repo: RepoRef): SessionSnapshot | undefined =>
  saved.find(({ snapshot }) => snapshot.repoName === repo.dir)?.snapshot

/**
 * Moves the session from `from` to `to`. Returns what was carried, which is nothing when `from`
 * had nothing to move, and whether it came from the last save and not from `from` itself.
 *
 * `saved` is the session's work as it was last saved. It is used for a repository `from` no longer
 * has the work of, its machine having been deleted, and for all of them when `from` cannot be
 * reached: whatever changed there since that save then stays behind on that machine.
 */
export async function moveSession(
  from: HandoffSandbox,
  to: HandoffSandbox,
  runId: string,
  repos: readonly RepoRef[],
  saved: CarriedWork = [],
): Promise<{ carried: CarriedWork; fromSave: boolean }> {
  let snapshots: { repo: RepoRef; snapshot: SessionSnapshot }[] = []
  let fromSave = false

  // Everything is pushed before anything is rebuilt, so a failure leaves the old sandbox whole.
  try {
    for (const repo of repos) {
      const last = saveOf(saved, repo)
      const save = await from.snapshotSession(runId, repo, last ?? null)
      const snapshot = save.snapshot ?? last

      if (snapshot) {
        snapshots.push({ repo, snapshot })
      }
    }
  } catch (cause) {
    if (!isSandboxOffline(cause) || saved.length === 0) {
      throw cause
    }

    snapshots = [...saved]
    fromSave = true
  }

  for (const { repo, snapshot } of snapshots) {
    await to.restoreSession(runId, repo, snapshot)
  }

  return { carried: snapshots, fromSave }
}

/** The last time the session's work was carried from one sandbox to another. */
export const LAST_MOVE_KEY = 'shuttle:last-move'

export interface SessionMove {
  readonly at: number
  readonly from: string
  readonly to: string
  /**
   * True when `from` could not be reached and the work came from its last save. Whatever
   * changed there after that save is still there, and is not in the session.
   */
  readonly fromSave: boolean
}

/** Checks the head of `pull` out as the session's worktree for its repository. */
async function checkoutPull(
  sandbox: HandoffSandbox,
  runId: string,
  repos: readonly RepoRef[],
  pull: NonNullable<SandboxBinding['pull']>,
): Promise<void> {
  // A pull request names its repository by id; one recorded by an earlier release, by name.
  const repo = findRepo(repos, pull.repo ?? pull.fullName)

  if (!repo) {
    throw new Error(
      `Cannot review ${pull.fullName}#${pull.number}: ${pull.fullName} is not linked to this session.`,
    )
  }

  if (pull.headSha === '') {
    throw new Error(
      `Cannot review ${pull.fullName}#${pull.number}: the session was started without the pull request's head commit.`,
    )
  }

  await sandbox.checkoutRef(
    runId,
    repo,
    pull.baseSha === '' ? { sha: pull.headSha } : { sha: pull.headSha, baseSha: pull.baseSha },
  )
}

/** Restores each repository's last save that `sandbox` no longer has. Says whether any was. */
async function restoreLost(
  sandbox: HandoffSandbox,
  runId: string,
  repos: readonly RepoRef[],
  saved: CarriedWork,
): Promise<boolean> {
  let lost = false

  for (const repo of reposWorkedOn(repos)) {
    const snapshot = saveOf(saved, repo)

    if (snapshot !== undefined) {
      lost = (await sandbox.restoreLostSession(runId, repo, snapshot)).restored || lost
    }
  }

  return lost
}

async function prepare(
  env: EngineEnv,
  storage: HandoffStorage | undefined,
  runId: string,
  name: string,
  binding: SandboxBinding,
): Promise<string> {
  const { repos, pull, baseShas } = binding
  const sandbox = sandboxStub(env, name)
  const home = storage ? await storage.get<string>(SANDBOX_HOME_KEY) : undefined

  const saved = storage && sandboxCarriesWork(name, env) ? await lastSavedWork(storage) : []

  const asked = reposWorkedOn(repos).map((repo) => ({
    dir: repo.dir,
    saved: saveOf(saved, repo) !== undefined,
  }))

  // The disk is asked each time: its machine may have been deleted since, or lost by its provider.
  if (
    prepared.get(runId) === name &&
    (home === undefined || home === name) &&
    (await sandbox.hasWorktrees(runId, asked)).here
  ) {
    return name
  }

  const { carried, fromSave } =
    storage !== undefined &&
    home !== undefined &&
    home !== '' &&
    home !== name &&
    sandboxCarriesWork(home, env) &&
    sandboxCarriesWork(name, env)
      ? await moveSession(sandboxStub(env, home), sandbox, runId, reposWorkedOn(repos), saved)
      : { carried: [], fromSave: false }

  const moved = carried.length > 0

  // What was carried is the newest copy of the session's work, and it is now here. Recording
  // it as this sandbox's last save lets the session leave again even if this one goes away.
  if (storage && moved) {
    await storage.put(LAST_SNAPSHOT_KEY, {
      at: Date.now(),
      sandboxName: name,
      repos: carried.map(({ repo, snapshot }) => ({
        name: repo.dir,
        head: snapshot.head,
        snapshotSha: snapshot.snapshotSha,
      })),
      carried,
    } satisfies SavedSnapshot)

    await storage.put(LAST_MOVE_KEY, {
      at: Date.now(),
      from: home ?? '',
      to: name,
      fromSave,
    } satisfies SessionMove)
  }

  // The session's own sandbox may have lost its disk since. Its work comes back before anything
  // is made afresh there, or the session would carry on without it.
  const lost = home === name && (await restoreLost(sandbox, runId, repos, saved))

  if (!moved) {
    await sandbox.ensureRepos(runId, [...repos], baseShas)

    // A review session reads a pull request, so its worktree is that pull request's head and
    // not the default branch. Done once per sandbox, here, so it lands in the sandbox the
    // session's tools use; after a move the worktree arrives with the rest of the session.
    if (pull && home !== name) {
      await checkoutPull(sandbox, runId, repos, pull)
    }
  }

  // After a move this only fills in repositories the session had not touched yet.
  await sandbox.ensureWorktree(runId, [...repos])

  // Once per sandbox for the run: the sandbox answers what it ran the first time.
  await runSessionSetup(env, sandbox, runId, binding)

  // After a move too: skills live beside the worktree, so they did not come with the session.
  await placeSessionSkills(env, storage, sandbox, name, runId, binding, lost)

  if (storage && home !== name) {
    await storage.put(SANDBOX_HOME_KEY, name)
  }

  prepared.set(runId, name)

  return name
}

/**
 * The session's sandbox, with its repositories and worktree in place. `owner` is what the
 * session's own turn decided about where it works (`sessionOwner`); anything else reads that.
 */
export async function prepareSessionSandbox(
  env: EngineEnv,
  storage: DurableObjectStorage | undefined,
  runId: string,
  binding: SandboxBinding,
  owner?: SessionOwner,
): Promise<SessionSandboxStub> {
  const name = await sandboxNameForSession(env, storage, runId, binding.sandboxName, owner)
  const key = `${runId}\n${name}`
  let pending = inFlight.get(key)

  if (!pending) {
    pending = prepare(env, storage, runId, name, binding).finally(() => inFlight.delete(key))
    inFlight.set(key, pending)
  }

  return sandboxStub(env, await pending)
}

/** A move someone asked for while the session was working. It happens when the turn ends. */
export const PENDING_PLACEMENT_KEY = 'shuttle:sandbox-placement-pending'

export interface PendingPlacement {
  /** Where to: one of a person's machines, or null for the cloud. */
  readonly placement: SandboxPlacement | null
}

/**
 * Carries out a move that was waiting for the session to stop working. Returns whether there
 * was one. A move that fails is dropped, and the session stays where it is.
 */
export async function applyPendingPlacement(
  env: EngineEnv,
  storage: DurableObjectStorage,
  runId: string,
  binding: SandboxBinding | null,
): Promise<boolean> {
  const pending = await storage.get<PendingPlacement>(PENDING_PLACEMENT_KEY)

  if (!pending) {
    return false
  }

  await storage.delete(PENDING_PLACEMENT_KEY)

  const before = await readSandboxPlacement(storage)

  await writeSandboxPlacement(storage, pending.placement)

  if (binding) {
    try {
      await prepareSessionSandbox(env, storage, runId, binding)
    } catch (cause) {
      await writeSandboxPlacement(storage, before)

      throw cause
    }
  }

  return true
}

/** Why a save is refused that would replace one its sandbox never got. The next message restores it. */
export const NOT_RESTORED =
  'the work this session saved before has not been restored to its sandbox'

/** The last time the session's work was saved to its git store, and what was saved. */
export const LAST_SNAPSHOT_KEY = 'shuttle:last-snapshot'

export interface SavedSnapshot {
  readonly at: number
  /** The sandbox the work was saved from. */
  readonly sandboxName: string
  /** What was saved this time. */
  readonly repos: readonly {
    /** The repository's `dir`. */
    readonly name: string
    readonly head: string
    readonly snapshotSha: string
  }[]
  /**
   * Everything needed to rebuild the work somewhere else without asking that sandbox again, with
   * the earlier save of a repository that was not there to be saved this time.
   */
  readonly carried?: CarriedWork
}

/** A save as storage holds it: one an earlier release made carries repositories in the old shape. */
type StoredSnapshot = Omit<SavedSnapshot, 'carried'> & {
  readonly carried?: readonly { readonly repo: PersistedRepo; readonly snapshot: SessionSnapshot }[]
}

/**
 * The sandbox whose copy of the session's work has to be saved, or null when none does: the
 * session's sandbox is shared, or the session has not worked anywhere yet.
 */
async function sandboxToSave(
  env: EngineEnv,
  storage: Pick<DurableObjectStorage, 'get'>,
): Promise<string | null> {
  const home = await storage.get<string>(SANDBOX_HOME_KEY)

  return home !== undefined && home !== '' && sandboxIsPersonal(home, env) ? home : null
}

/** Whether there is anything to do when the session stops working: work to save, or a move to make. */
export async function savesWhenStopped(
  env: EngineEnv,
  storage: Pick<DurableObjectStorage, 'get'>,
): Promise<boolean> {
  return (
    (await sandboxToSave(env, storage)) !== null ||
    (await storage.get<PendingPlacement>(PENDING_PLACEMENT_KEY)) !== undefined
  )
}

/** The session's work as last saved, in the form another sandbox rebuilds from. */
export async function lastSavedWork(storage: HandoffStorage): Promise<CarriedWork> {
  const saved = await storage.get<StoredSnapshot>(LAST_SNAPSHOT_KEY)

  return (saved?.carried ?? []).flatMap(({ repo, snapshot }) => {
    const read = readRepoRef(repo)

    return read === null ? [] : [{ repo: read, snapshot }]
  })
}

/**
 * Saves the session's work to its git store from the sandbox it is in, without moving it. Called
 * when a session stops working, so what an agent did survives the sandbox being lost and is
 * there to pick up from anywhere.
 *
 * Returns null where there is nothing to do: the session's sandbox is shared, or the session has
 * not worked anywhere yet.
 */
export async function saveSessionWork(
  env: EngineEnv,
  storage: HandoffStorage,
  runId: string,
  repos: readonly RepoRef[],
  now = Date.now(),
): Promise<SavedSnapshot | null> {
  const home = await sandboxToSave(env, storage)

  if (home === null) {
    return null
  }

  const sandbox = sandboxStub(env, home)
  const before = await lastSavedWork(storage)
  const saved = []
  const carried = []

  for (const repo of reposWorkedOn(repos)) {
    const last = saveOf(before, repo)
    const save = await sandbox.snapshotSession(runId, repo, last ?? null)

    if (save.snapshot !== null) {
      const { snapshot } = save

      saved.push({ name: repo.dir, head: snapshot.head, snapshotSha: snapshot.snapshotSha })
      carried.push({ repo, snapshot })
    } else if (save.why === 'fresh') {
      throw new Error(
        `Could not save ${repo.dir}: ${NOT_RESTORED}, and saving now would replace it`,
      )
    } else if (last !== undefined) {
      // Not in this sandbox any more, so its last save is still the newest copy there is.
      carried.push({ repo, snapshot: last })
    }
  }

  if (saved.length === 0) {
    return null
  }

  const record: SavedSnapshot = { at: now, sandboxName: home, repos: saved, carried }

  await storage.put(LAST_SNAPSHOT_KEY, record)

  return record
}
