import { oc } from '@orpc/contract'
import { z } from 'zod'

import { Ok } from './common'
import { AcpHarness, BuiltInHarness, HarnessId, Team, VendorModel } from './harness'

/** The agents offered on the Connections page: every built-in one that signs in with a vendor. */
export const ConnectableHarness = BuiltInHarness.exclude(['shuttle'])
export type ConnectableHarness = z.infer<typeof ConnectableHarness>

/** An agent that runs in the sandbox under the developer's own subscription. */
export const VendorHarness = z.union([ConnectableHarness, AcpHarness])
export type VendorHarness = z.infer<typeof VendorHarness>

export const Connection = z.object({
  harness: ConnectableHarness,
  label: z.string(),
  /** Signed in somewhere: in the cloud, on this machine, or both. */
  connected: z.boolean(),
  /** Signed in in the viewer's cloud sandbox. */
  cloud: z.boolean(),
  /** Signed in on this machine. Null outside the desktop app, where there is no machine. */
  local: z.boolean().nullable(),
  updatedAt: z.number().nullable(),
})
export type Connection = z.infer<typeof Connection>

export const ConnectionsState = z.object({
  /** Whether `local` was asked, which it is from the desktop app. */
  machine: z.boolean(),
  /** The harness new sessions start on. */
  defaultHarness: HarnessId,
  /** The team new Shuttle sessions start with. */
  defaultTeam: Team,
  /** Subscriptions need the container sandbox; `memory` cannot run the agents. */
  mode: z.enum(['memory', 'container']),
  /** False when the worker has no key to encrypt stored sign-ins with. */
  canStore: z.boolean(),
  /**
   * True when the host keeps the defaults for new sessions as they are: no one may change them,
   * so nothing should try to save them.
   */
  defaultsLocked: z.boolean(),
  connections: z.array(Connection).readonly(),
})
export type ConnectionsState = z.infer<typeof ConnectionsState>

/** What new sessions start with. */
export const SessionDefaults = z.object({ defaultHarness: HarnessId, defaultTeam: Team })
export type SessionDefaults = z.infer<typeof SessionDefaults>

/** Where an event sits in the sign-in's event file. `seq` starts at 1 and has no gaps. */
const LoginEventPosition = { seq: z.number(), at: z.number() }

/** What the vendor CLI said while signing in. */
export const LoginEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('login_prompt'),
    url: z.string(),
    /** A code to enter at `url`. Empty when the agent expects a code back instead. */
    code: z.string(),
    /** True when the user must paste a code from `url` back to the agent to finish. */
    needsCode: z.boolean().optional(),
    ...LoginEventPosition,
  }),
  z.object({
    type: z.literal('login_done'),
    success: z.boolean(),
    error: z.string().optional(),
    ...LoginEventPosition,
  }),
])
export type LoginEvent = z.infer<typeof LoginEvent>

/** A sign-in's events from one offset on, and whether it has connected the agent. */
export const LoginProgress = z.object({
  events: z.array(LoginEvent),
  /** Pass this as `offset` on the next read. */
  offset: z.number(),
  /** True once the sign-in has ended. Nothing follows. */
  done: z.boolean(),
  connected: z.boolean(),
  error: z.string().optional(),
})
export type LoginProgress = z.infer<typeof LoginProgress>

/**
 * The agent a `/workspace/connections/{harness}/…` path names. Any text is accepted here so the
 * Worker can answer 404 for an agent it does not know, as it does for any other missing thing.
 */
export const ConnectionParams = z.object({ harness: z.string().min(1) })

/** The sign-in a `/workspace/connections/{harness}/login/{loginId}/…` path names. */
export const LoginParams = ConnectionParams.extend({
  loginId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
})

/** The person's own cloud machine, as far as deleting it goes. */
export const MachineState = z.object({
  /**
   * Whether they have one that `deleteMachine` can delete, running or stopped. False as well where
   * people have no machine of their own, and where the host keeps the ones it makes.
   */
  deletable: z.boolean(),
})
export type MachineState = z.infer<typeof MachineState>

/** Why a machine was kept. */
export const MachineKept = z.discriminatedUnion('reason', [
  /** An agent, a command or a terminal is at work in it. */
  z.object({ reason: z.literal('in-use') }),
  /**
   * There is work on it that is not known to be saved: of these sessions, or in these repositories
   * where it is no session's, each with why. `commits` are the ones to put on a branch named after a
   * session for the repository's commits and stashes to be saved, at most 20 at a time.
   */
  z.object({
    reason: z.literal('unsaved'),
    sessions: z.array(z.object({ sessionId: z.string(), why: z.string() })).readonly(),
    repositories: z
      .array(
        z.object({ name: z.string(), why: z.string(), commits: z.array(z.string()).readonly() }),
      )
      .readonly(),
  }),
])
export type MachineKept = z.infer<typeof MachineKept>

/** What came of asking for the person's cloud machine to be deleted. */
export const MachineDeletion = z.discriminatedUnion('deleted', [
  z.object({ deleted: z.literal(true) }),
  z.object({ deleted: z.literal(false), kept: MachineKept }),
])
export type MachineDeletion = z.infer<typeof MachineDeletion>

/**
 * Connecting a coding agent subscription. Sign-in is always the vendor CLI's own flow, run in a
 * sandbox container: Shuttle shows the link or code the CLI prints and passes back what the CLI
 * asks for.
 */
export const connectionsContract = {
  list: oc.route({ method: 'GET', path: '/workspace/connections' }).output(ConnectionsState),

  /** Sets the harness and team new sessions start with. Either may be left out to keep it. */
  setDefault: oc
    .route({ method: 'PUT', path: '/workspace/connections/default' })
    .input(z.object({ harness: HarnessId.optional(), team: Team.optional() }))
    .output(SessionDefaults),

  disconnect: oc
    .route({ method: 'DELETE', path: '/workspace/connections/{harness}' })
    .input(ConnectionParams)
    .output(z.object({ removed: z.boolean() })),

  /** Whether the person has a cloud machine to delete. Asking never makes or starts one. */
  machine: oc.route({ method: 'GET', path: '/workspace/machine' }).output(MachineState),

  /**
   * Deletes the person's own cloud machine and its disk, sign-ins included, once the work of every
   * session on it is known to be saved. What git ignores (`.env` files, dependencies, build output)
   * is not saved and goes with it, as does anything outside the sessions' repositories.
   */
  deleteMachine: oc.route({ method: 'DELETE', path: '/workspace/machine' }).output(MachineDeletion),

  /** The models the agent offers. */
  models: oc
    .route({ method: 'GET', path: '/workspace/connections/{harness}/models' })
    .input(ConnectionParams)
    .output(z.object({ harness: VendorHarness, models: z.array(VendorModel).readonly() })),

  login: {
    start: oc
      .route({ method: 'POST', path: '/workspace/connections/{harness}/login' })
      .input(ConnectionParams)
      .output(z.object({ loginId: z.string() })),

    follow: oc
      .route({ method: 'GET', path: '/workspace/connections/{harness}/login/{loginId}' })
      .input(LoginParams.extend({ offset: z.coerce.number().int().min(0).optional() }))
      .output(LoginProgress),

    /** Passes back a code the vendor CLI asked for. */
    sendCode: oc
      .route({ method: 'POST', path: '/workspace/connections/{harness}/login/{loginId}/code' })
      .input(LoginParams.extend({ code: z.string().trim().min(1) }))
      .output(Ok),

    cancel: oc
      .route({ method: 'POST', path: '/workspace/connections/{harness}/login/{loginId}/cancel' })
      .input(LoginParams)
      .output(Ok),
  },
}
