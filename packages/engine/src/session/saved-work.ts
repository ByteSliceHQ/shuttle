import { DEMO_REPO } from '@shuttle/sandbox/names'

import type { EngineEnv } from '../env'
import type { SessionActivity } from '../workspace/scope'
import { readSandboxBinding } from './bind-sandbox'
import { SANDBOX_HOME_KEY, saveSessionWork } from './handoff'

/**
 * Whether a session's work would survive losing a sandbox. `tail` is how far the session's log had
 * got when its work was saved, so a later look can tell whether it has worked since.
 */
export type WorkSaved =
  | { readonly saved: true; readonly tail: number }
  | { readonly saved: false; readonly why: string }

/**
 * Saves the session's work from a sandbox and says whether that is everything it has there
 * (`entries`, the names in its directory). Anything that could not be told is a no: the answer
 * decides whether a machine may be deleted.
 */
export async function confirmWorkSaved(
  env: EngineEnv,
  storage: DurableObjectStorage,
  runId: string,
  at: { readonly sandboxName: string; readonly entries: readonly string[] },
  now: { readonly activity: SessionActivity; readonly tail: number } | null,
): Promise<WorkSaved> {
  const home = await storage.get<string>(SANDBOX_HOME_KEY)
  const binding = await readSandboxBinding(storage, runId)

  if (now === null || binding === null || home === undefined || home === '') {
    return { saved: false, why: 'Shuttle has no record of where this session works.' }
  }

  // Its work was carried off when it moved, and what it left behind is an old copy.
  if (home !== at.sandboxName) {
    return { saved: true, tail: now.tail }
  }

  if (now.activity === 'working') {
    return { saved: false, why: 'It is working.' }
  }

  try {
    const repos = binding.repos.length > 0 ? binding.repos : [DEMO_REPO]
    const record = await saveSessionWork(env, storage, runId, repos)
    const saved = new Set(record?.repos.map((repo) => repo.name))
    const missing = at.entries.filter((entry) => !saved.has(entry))

    return missing.length === 0
      ? { saved: true, tail: now.tail }
      : { saved: false, why: `Not in a repository Shuttle saves: ${missing.join(', ')}.` }
  } catch (cause) {
    return { saved: false, why: cause instanceof Error ? cause.message : String(cause) }
  }
}
