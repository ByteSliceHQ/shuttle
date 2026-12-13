import { Schema } from 'effect'

import { orgOfRun } from '@shuttle/api'
import type { RepoRef } from '@shuttle/core/repo-ref'
import {
  ChangeBranchesSchema,
  PersistedRepoSchema,
  readRepoRefs,
  SessionEnvironmentSchema,
  type PersistedRepo,
} from '@shuttle/core/workspace'
import type { SessionEnvironment } from '@shuttle/sandbox/environment'
import { localSandboxName, sandboxesArePersonal, userSandboxName } from '@shuttle/sandbox/names'

import type { EngineEnv } from '../env'
import { shuttleModule } from './scope'
import { askedByService, readSponsor } from './sponsor'

const PullRefSchema = Schema.Struct({
  /** The `RepoRef` id of the pull request's repository. Absent in earlier releases. */
  repo: Schema.optional(Schema.String),
  fullName: Schema.String,
  number: Schema.Finite,
  headSha: Schema.String,
  baseSha: Schema.String,
})

export const SANDBOX_BINDING_KEY = 'shuttle:sandbox-binding'

export interface SandboxBinding {
  readonly sandboxName: string
  readonly repos: readonly RepoRef[]
  /** Per repository id, the commit the session starts from. Absent: each default branch's head. */
  readonly baseShas?: Readonly<Record<string, string>>
  /**
   * Setup commands and environment variable names. Values are asked of the host's port when a
   * process starts and are never kept here.
   */
  readonly environment?: SessionEnvironment
  /** How the branches the session publishes are named. Absent: Shuttle's own naming. */
  readonly changeBranches?: { readonly prefix: string }
  /**
   * The pull request a review session reads. Its head is checked out as the session's worktree
   * when the session's sandbox is prepared (see `handoff.ts`), in whichever sandbox that is.
   */
  readonly pull?: {
    /** The `RepoRef` id of its repository. Absent in a binding of an earlier release. */
    readonly repo?: string
    readonly fullName: string
    readonly number: number
    readonly headSha: string
    readonly baseSha: string
  }
  /**
   * What an effect needs of the session itself and cannot read from its thread: the thread's id,
   * to send it an event, and what the host attached to the session. Absent in a binding made
   * before this was recorded.
   */
  readonly session?: {
    readonly threadId: string
    readonly hostMetadata: Readonly<Record<string, string>>
  }
}

/** A binding as storage holds it: one an earlier release wrote has its repositories in the old shape. */
type StoredBinding = Omit<SandboxBinding, 'repos'> & { readonly repos: readonly PersistedRepo[] }

const memoryBindings = new Map<string, SandboxBinding>()

type Writable<T> = { -readonly [K in keyof T]: T[K] }

export function createBindSandboxEffect(storage?: DurableObjectStorage) {
  return shuttleModule.effect({
    type: 'shuttle.bindSandbox',
    placement: 'local',
    input: Schema.Struct({
      sandboxName: Schema.String,
      repos: Schema.Array(PersistedRepoSchema),
      baseShas: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      environment: Schema.optional(SessionEnvironmentSchema),
      changeBranches: Schema.optional(ChangeBranchesSchema),
      pull: Schema.optional(PullRefSchema),
      hostMetadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
    execute: async (input, ctx) => {
      const binding: Writable<SandboxBinding> = {
        sandboxName: input.sandboxName,
        repos: readRepoRefs(input.repos),
        baseShas: input.baseShas,
        // The session's own thread binds its sandbox, so this effect's thread is the session's.
        session: { threadId: ctx.threadId, hostMetadata: input.hostMetadata ?? {} },
      }

      if (input.environment !== undefined) {
        binding.environment = input.environment
      }

      if (input.changeBranches !== undefined) {
        binding.changeBranches = input.changeBranches
      }

      if (input.pull !== undefined) {
        binding.pull = input.pull
      }

      if (storage) {
        await storage.put(SANDBOX_BINDING_KEY, binding)
      } else {
        memoryBindings.set(ctx.runId, binding)
      }

      return [
        shuttleModule.input('sandbox.bound', {
          sandboxName: input.sandboxName,
          repoCount: input.repos.length,
        }),
      ]
    },
  })
}

/** True for a string that is neither missing nor empty. */
function isPresent(value: string | null): value is string {
  return value !== null && value !== ''
}

export async function readSandboxBinding(
  storage: DurableObjectStorage | undefined,
  runId?: string,
): Promise<SandboxBinding | null> {
  if (storage) {
    const value = await storage.get<StoredBinding>(SANDBOX_BINDING_KEY)

    return value === undefined ? null : { ...value, repos: readRepoRefs(value.repos) }
  }

  if (runId !== undefined && runId !== '') {
    return memoryBindings.get(runId) ?? null
  }

  return null
}

export const SANDBOX_PLACEMENT_KEY = 'shuttle:sandbox-placement'

/**
 * Where a person asked for a session to run, when that is one of their own machines. A session
 * with no placement runs in the cloud, on the deployment's provider.
 */
export interface SandboxPlacement {
  readonly kind: 'local'
  /** Whose machine it is. */
  readonly userId: string
  readonly deviceId: string
}

type PlacementStorage = Pick<DurableObjectStorage, 'get' | 'put' | 'delete'>

/**
 * Whether the credential port said the latest vendor turn for `sponsorId` runs on that person's
 * own credential. Where sandboxes are personal, only such a turn goes to the person's sandbox.
 */
export const TURN_OWNER_STORAGE_KEY = 'shuttle:turnOwner'

interface TurnOwnerDecision {
  readonly sponsorId: string
  /** True when the turn is the person's own; false when an organization, or nobody, pays. */
  readonly personal: boolean
}

/**
 * Remembers whose a sponsor's turns are, as the credential port answered for the turn about to
 * run, so that turn and everything it does in a sandbox are placed by that one answer.
 */
export async function writeTurnOwnerDecision(
  storage: Pick<DurableObjectStorage, 'get' | 'put'>,
  decision: TurnOwnerDecision,
): Promise<void> {
  const known = await storage.get<TurnOwnerDecision>(TURN_OWNER_STORAGE_KEY)

  if (known?.sponsorId !== decision.sponsorId || known.personal !== decision.personal) {
    await storage.put(TURN_OWNER_STORAGE_KEY, decision)
  }
}

export async function readSandboxPlacement(
  storage: Pick<DurableObjectStorage, 'get'>,
): Promise<SandboxPlacement | null> {
  return (await storage.get<SandboxPlacement>(SANDBOX_PLACEMENT_KEY)) ?? null
}

export async function writeSandboxPlacement(
  storage: PlacementStorage,
  placement: SandboxPlacement | null,
): Promise<void> {
  if (placement) {
    await storage.put(SANDBOX_PLACEMENT_KEY, placement)
  } else {
    await storage.delete(SANDBOX_PLACEMENT_KEY)
  }
}

/**
 * The sandbox a session's work runs in right now.
 *
 * A session placed on a person's own machine runs there for as long as it is working for that
 * person. When someone else gives it work, that turn runs in the cloud instead: a machine only
 * ever runs its owner's turns, on its owner's sign-ins. The session's work follows it either way
 * (see `handoff.ts`).
 *
 * Where each person has a sandbox of their own (Daytona, Archil), a session runs in the one that
 * belongs to whoever it is working for (see `sponsor.ts`), so that person's sign-ins are the only
 * ones near the work. That holds for a turn on the person's own credential. When the host's
 * credential port says an organization pays for that person's turns, they run in the sandbox the
 * session was bound to, as they would with personal sandboxes off. Until a vendor turn has asked
 * the port, the person's own is assumed, which is Shuttle's standalone answer. Work an
 * organization's service asked for has no person and runs in the bound sandbox. Elsewhere a
 * session runs in the sandbox it was bound to: its folder's.
 */
export async function sandboxNameForSession(
  env: Pick<EngineEnv, 'SHUTTLE_WORKSPACE_MODE'>,
  storage: DurableObjectStorage | undefined,
  runId: string,
  boundName: string,
): Promise<string> {
  if (!storage) {
    return boundName
  }

  const orgId = orgOfRun(runId)
  const sponsorId = await readSponsor(storage)
  const placement = await readSandboxPlacement(storage)

  if (
    placement !== null &&
    isPresent(orgId) &&
    (sponsorId === placement.userId || (sponsorId === null && !(await askedByService(storage))))
  ) {
    return localSandboxName(orgId, placement.userId, placement.deviceId)
  }

  if (!sandboxesArePersonal(env) || !isPresent(orgId) || !isPresent(sponsorId)) {
    return boundName
  }

  const decided = await storage.get<TurnOwnerDecision>(TURN_OWNER_STORAGE_KEY)

  return decided?.sponsorId === sponsorId && !decided.personal
    ? boundName
    : userSandboxName(orgId, sponsorId)
}
