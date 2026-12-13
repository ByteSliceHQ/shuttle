import { orgOfRun, scopedRunId } from '@shuttle/api'
import type { AgentRunState } from '@shuttle/sandbox/agent-runs'
import { sandboxesArePersonal } from '@shuttle/sandbox/names'

import { sandboxStub, type EngineEnv, type SessionSandboxStub } from '../env'
import { DEFAULT_HARNESS, readPinnedHarness, type HarnessId } from '../harness'
import { loomsStub } from '../looms-stub'
import {
  resolveTurnOwner,
  sponsorCredentials,
  type CredentialOwner,
  type CredentialPort,
} from '../ports/credentials'
import { runNames } from '../tenancy/run-names'
import { readSponsor } from './sponsor'

/**
 * Where a session's work runs is a fact about the session, not about any one turn.
 *
 * Where each person has a sandbox of their own, a session works in its sponsor's sandbox when the
 * credential port says the session's own harness runs on that person's credential, and in the
 * sandbox it was bound to otherwise. That is decided for the pair (sponsor, session harness) and
 * kept: by the session's own turn, or by anything that needs the sandbox before one has run. It
 * changes only when a different person asks for work or the session's harness changes, and never
 * while one of the session's vendor agents is still working. A turn of an agent the conductor
 * delegated to never decides it: that turn runs where the session is.
 */

export const SESSION_OWNER_STORAGE_KEY = 'shuttle:sessionOwner'

/** Whom a session works for, and whether in that person's own sandbox. */
export interface SessionOwner {
  /** The person the session works for. Null when nobody has asked or a service did. */
  readonly sponsorId: string | null
  /** The session's own harness when this was decided. */
  readonly harness: HarnessId
  /** True when the session's work runs in the sponsor's own sandbox. */
  readonly personal: boolean
}

type OwnerStorage = Pick<DurableObjectStorage, 'get' | 'put' | 'list'>

/** What the session's own turn already knows, so the port is not asked twice for it. */
export interface SessionTurn {
  readonly sponsorId: string | null
  readonly harness: HarnessId
  /** The port's answer for this very request, when the turn has asked it already. */
  readonly owner?: CredentialOwner | null
}

export async function readSessionOwner(
  storage: Pick<DurableObjectStorage, 'get'>,
): Promise<SessionOwner | null> {
  return (await storage.get<SessionOwner>(SESSION_OWNER_STORAGE_KEY)) ?? null
}

/** Where the runs of a decision that was kept work: the sandbox it placed the session in. */
export type DecisionSandbox = (decided: SessionOwner) => Promise<string>

interface VendorConversationRecord {
  readonly pending?: { readonly runKey: string; readonly startedAt?: number }
}

/**
 * How long a pending turn whose run cannot be confirmed still holds the session: its sandbox could
 * not be asked (a provider error, a removed account) for this long since the run was started or
 * last seen running. After it, the turn no longer keeps anyone else waiting.
 */
export const UNCONFIRMED_RUN_HOLD_MS = 10 * 60 * 1000

/** When each pending run was last seen running, or first asked about, by run key. */
const RUNS_SEEN_STORAGE_KEY = 'shuttle:vendor-runs-seen'

/**
 * Whether a vendor agent of this session has a turn under way, its own or a delegated one, as the
 * sandbox the session works in says. The sandbox is only looked at, never woken or created: one
 * that is not running has no agent running. A pending turn whose run the sandbox does not know is
 * forgotten; one whose run has stopped does not count. One the sandbox cannot answer about counts
 * for `UNCONFIRMED_RUN_HOLD_MS` from when it was last seen, and then no longer.
 */
async function vendorTurnRunning(
  env: EngineEnv,
  storage: OwnerStorage,
  inSandbox: string | null,
  now: number = Date.now(),
): Promise<boolean> {
  const conversations = await storage.list<VendorConversationRecord>({ prefix: 'shuttle:vendor:' })
  const sandbox = inSandbox === null ? null : sandboxStub(env, inSandbox)
  const seenBefore = (await storage.get<Record<string, number>>(RUNS_SEEN_STORAGE_KEY)) ?? {}
  const seen = new Map<string, number>()
  let running = false

  for (const [key, conversation] of conversations) {
    const pending = conversation.pending

    if (pending === undefined) {
      continue
    }

    const state = sandbox === null ? 'unknown' : await peekRunState(sandbox, pending.runKey)

    if (state === 'running' || state === 'starting') {
      seen.set(pending.runKey, now)
      running = true
      continue
    }

    if (state === 'unknown') {
      const since = seenBefore[pending.runKey] ?? pending.startedAt ?? now

      seen.set(pending.runKey, since)
      running ||= now - since <= UNCONFIRMED_RUN_HOLD_MS
      continue
    }

    if (state === 'missing') {
      const { pending: _pending, ...rest } = conversation

      await storage.put(key, rest)
    }
  }

  const kept = Object.fromEntries(seen)

  if (JSON.stringify(kept) !== JSON.stringify(seenBefore)) {
    await storage.put(RUNS_SEEN_STORAGE_KEY, kept)
  }

  return running
}

/** What the sandbox says of a run, without waking it. `unknown` when it cannot be asked. */
async function peekRunState(
  sandbox: Pick<SessionSandboxStub, 'peekAgentRunState'>,
  runKey: string,
): Promise<AgentRunState | 'asleep' | 'unknown'> {
  try {
    return (await sandbox.peekAgentRunState(runKey)).state
  } catch {
    return 'unknown'
  }
}

/**
 * The session's own harness: the one pinned on it, else the one its first turn will pin. Shuttle's
 * own credential answer does not depend on the harness, so with it the workspace is not asked.
 */
async function sessionHarness(
  env: EngineEnv,
  storage: OwnerStorage,
  runId: string,
): Promise<HarnessId> {
  const pinned = await readPinnedHarness(storage)

  if (pinned !== null) {
    return pinned
  }

  if (portOf(env) === sponsorCredentials) {
    return DEFAULT_HARNESS
  }

  const workspace = scopedRunId(orgOfRun(runId), runNames(env).workspace)

  return (await loomsStub(env.LOOMS_RUN, workspace).getHarness()).harness
}

function portOf(env: EngineEnv): CredentialPort {
  return env.CREDENTIALS ?? sponsorCredentials
}

/**
 * Whom the session works for, and where: decided once for each (sponsor, session harness) and
 * kept, as the module comment says. `turn` is the session's own turn asking, with what it knows.
 */
export async function sessionOwner(
  env: EngineEnv,
  storage: OwnerStorage,
  runId: string,
  turn?: SessionTurn,
  sandboxOf?: DecisionSandbox,
): Promise<SessionOwner> {
  const sponsorId = turn === undefined ? await readSponsor(storage) : turn.sponsorId
  const orgId = orgOfRun(runId)

  // Where sandboxes are not each person's own, a session always works where it was bound, and
  // there is nothing to decide or keep.
  if (!sandboxesArePersonal(env) || orgId === null || orgId === '') {
    const harness = turn?.harness ?? (await readPinnedHarness(storage)) ?? DEFAULT_HARNESS

    return { sponsorId, harness, personal: false }
  }

  const harness = turn?.harness ?? (await sessionHarness(env, storage, runId))
  const known = await readSessionOwner(storage)

  if (known !== null && known.sponsorId === sponsorId && known.harness === harness) {
    return known
  }

  // The session never moves under an agent that is working in it. What was kept puts only its
  // own sponsor's work in their sandbox (`sandboxNameForSession`), so anyone else's goes elsewhere.
  if (
    known !== null &&
    (await vendorTurnRunning(env, storage, sandboxOf === undefined ? null : await sandboxOf(known)))
  ) {
    return known
  }

  const decided: SessionOwner = {
    sponsorId,
    harness,
    personal: await worksInOwnSandbox(env, { runId, orgId, sponsorId, harness }, turn?.owner),
  }

  await storage.put(SESSION_OWNER_STORAGE_KEY, decided)

  return decided
}

/**
 * Whether the port says the session's harness runs on the sponsor's own credential. For Shuttle's
 * own loop (`shuttle`) too: only an answer naming the sponsor puts the session in their sandbox.
 */
async function worksInOwnSandbox(
  env: EngineEnv,
  session: {
    readonly runId: string
    readonly orgId: string
    readonly sponsorId: string | null
    readonly harness: HarnessId
  },
  asked: CredentialOwner | null | undefined,
): Promise<boolean> {
  const { orgId, sponsorId } = session

  if (sponsorId === null) {
    return false
  }

  if (asked !== undefined) {
    return asked?.kind === 'person' && asked.userId === sponsorId
  }

  const port = portOf(env)

  // Shuttle's own answer reads nothing but the sponsor, so it is not given the sign-ins.
  const sponsorConnected =
    port === sponsorCredentials
      ? []
      : (
          await loomsStub(
            env.LOOMS_RUN,
            scopedRunId(orgId, runNames(env).workspace),
          ).listCredentials(sponsorId)
        ).map((entry) => entry.harness)

  const owner = await resolveTurnOwner(port, { ...session, sponsorId, sponsorConnected })

  return owner?.kind === 'person'
}
