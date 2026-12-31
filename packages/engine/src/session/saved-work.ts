import { DEMO_REPO } from '@shuttle/sandbox/names'
import { isJsonObject, type RunState } from '@swirls/looms/core'

import { sandboxStub, type EngineEnv } from '../env'
import type { SessionActivity } from '../workspace/scope'
import { readSandboxBinding } from './bind-sandbox'
import { lastSavedWork, SANDBOX_HOME_KEY, saveSessionWork } from './handoff'

/**
 * Whether a session's work would survive losing a sandbox. `tail` is how far the session's log had
 * got when its work was saved, so a later look can tell whether it has worked since. `snapshots` has
 * the commit of its latest save of each repository.
 */
export type WorkSaved =
  | { readonly saved: true; readonly tail: number; readonly snapshots: readonly string[] }
  | { readonly saved: false; readonly why: string }

/**
 * Whether the session is saving its work after it stopped, or waiting to try that again. A run that
 * has ended does neither, whatever its thread last said: nothing is delivered to it any more.
 */
export function isSavingWork(run: Pick<RunState, 'status' | 'threads' | 'rootThreadId'>): boolean {
  if (run.status !== 'running') {
    return false
  }

  const state = run.threads[run.rootThreadId ?? '']?.state

  return isJsonObject(state) && state.saving !== undefined
}

/**
 * Saves the session's work from a sandbox and says whether that is everything it has there
 * (`entries`, the names in its directory) but the files git ignores. Anything that could not be told is a no: the answer
 * decides whether a machine may be deleted.
 */
export async function confirmWorkSaved(
  env: EngineEnv,
  storage: DurableObjectStorage,
  runId: string,
  at: { readonly sandboxName: string; readonly entries: readonly string[] },
  now: {
    readonly activity: SessionActivity
    readonly tail: number
    readonly saving?: boolean
  } | null,
): Promise<WorkSaved> {
  const home = await storage.get<string>(SANDBOX_HOME_KEY)
  const binding = await readSandboxBinding(storage, runId)

  if (now === null || binding === null || home === undefined || home === '') {
    return { saved: false, why: 'Shuttle has no record of where this session works.' }
  }

  // Its work was carried off when it moved, and what it left behind is an old copy.
  const moved = home !== at.sandboxName

  if (!moved && now.activity === 'working') {
    return { saved: false, why: 'It is working.' }
  }

  // It would go on after the machine is gone, and make a new one to look for the work in.
  if (!moved && now.saving === true) {
    return { saved: false, why: 'It is still saving its work. Try again in a few minutes.' }
  }

  try {
    const repos = (binding.repos.length > 0 ? binding.repos : [DEMO_REPO]).filter((repo) =>
      at.entries.includes(repo.dir),
    )

    const saved = new Set(
      moved
        ? repos.map((repo) => repo.dir)
        : (await saveSessionWork(env, storage, runId, binding.repos))?.repos.map(
            ({ name }) => name,
          ),
    )

    const missing = at.entries.filter((entry) => !saved.has(entry))

    if (missing.length > 0) {
      return { saved: false, why: `Not in a repository Shuttle saves: ${missing.join(', ')}.` }
    }

    const sandbox = sandboxStub(env, at.sandboxName)
    const left: string[] = []

    for (const repo of repos) {
      left.push(...(await sandbox.leftBehind(runId, repo, moved)).left)
    }

    if (left.length > 0) {
      return { saved: false, why: `Shuttle does not save ${left.join(', ')}.` }
    }

    const snapshots = (await lastSavedWork(storage)).map(({ snapshot }) => snapshot.snapshotSha)

    return { saved: true, tail: now.tail, snapshots }
  } catch (cause) {
    return { saved: false, why: cause instanceof Error ? cause.message : String(cause) }
  }
}
