import { ORPCError } from '@orpc/server'

import type { ConnectableHarness } from '@shuttle/api'
import { DEVICE_ID } from '@shuttle/runner-protocol'
import { isTerminalBridgeEvent, type BridgeEvent } from '@shuttle/sandbox/bridge/protocol'
import {
  connectionsSandboxName,
  isLocalSandbox,
  localSandboxName,
  sandboxesArePersonal,
  sandboxIsPersonal,
  userSandboxName,
} from '@shuttle/sandbox/names'

import { workspaceRunId } from '../config'
import { CredentialsKeyMissingError } from '../credentials/store'
import { sandboxStub, type EngineEnv } from '../env'
import { parseHarness, type VendorHarnessId } from '../harness'
import { loomsStub } from '../looms-stub'
import { ownLoopUnavailable } from '../model-source'
import { isServiceActorId } from '../ports/identity'
import { parseTeam, teamOffered } from '../team'
import type { Actor } from '../tenancy/access'
import {
  CONNECTABLE_HARNESSES,
  harnessOffered,
  offeredHarnesses,
  removeSignInFiles,
  signInFilesPresent,
  storedSignInFiles,
  vendorHarnessInfo,
} from '../vendor/harnesses'
import {
  builtInVendorModels,
  CATALOGUE_TTL_MS,
  listsOwnModels,
  parseVendorModels,
  type VendorModel,
} from '../vendor/models'
import { api, badRequest, forbidden, notFound, type ApiContext } from './base'
import { deleteMachine } from './delete-machine'
import { apiHandler } from './handler'
import type { ApiModule } from './serve'

/**
 * Connecting a coding agent subscription. Sign-in is always the vendor CLI's own flow, run in a
 * sandbox container: Shuttle shows the link or code the CLI prints and passes back what the CLI
 * asks for. Once the CLI reports success its sign-in files are stored, encrypted, so sessions can
 * place them in their own containers.
 *
 *   GET    /workspace/connections
 *   POST   /workspace/connections/:harness/login                  start sign-in
 *   GET    /workspace/connections/:harness/login/:id?offset=N     follow it
 *   POST   /workspace/connections/:harness/login/:id/code         pass a code back
 *   POST   /workspace/connections/:harness/login/:id/cancel
 *   DELETE /workspace/connections/:harness                        disconnect
 *   GET    /workspace/machine                                     whether there is one to delete
 *   DELETE /workspace/machine                                     delete the person's machine
 *   GET    /workspace/connections/:harness/models                 models the agent offers
 *   PUT    /workspace/connections/default                         harness for new sessions
 */

/** The header the desktop app sends to say "on this machine", with the machine's id. */
const DEVICE_HEADER = 'x-shuttle-device'

/** Sign-ins run in a sandbox of the person's own, apart from any folder's workspace. */
function connectionsSandbox(env: EngineEnv, actor: Actor, request: Request): string {
  const deviceId = request.headers.get(DEVICE_HEADER)

  // Asked from the desktop app, a sign-in happens on that machine and stays there: a session
  // working there uses it, and it never leaves for the cloud. The name is built from the
  // caller, so the machine is one of their own.
  if (deviceId !== null && deviceId !== '' && DEVICE_ID.test(deviceId)) {
    return localSandboxName(actor.orgId, actor.userId, deviceId)
  }

  // Where each person has a sandbox of their own, they sign in there, where their sessions run.
  return sandboxesArePersonal(env)
    ? userSandboxName(actor.orgId, actor.userId)
    : connectionsSandboxName(actor.orgId, actor.userId)
}

/** Where the caller's sign-ins are recorded and where they happen. */
function places({ env, actor, request }: ApiContext) {
  const sandboxName = connectionsSandbox(env, actor, request)

  return {
    credentials: loomsStub(env.LOOMS_RUN, workspaceRunId(env, actor.orgId)),
    sandboxName,
    sandbox: sandboxStub(env, sandboxName),
    /** Whether that sandbox is on one of the person's machines. */
    onMachine: isLocalSandbox(sandboxName),
    /** Whether sign-ins are kept in this sandbox and nowhere else. */
    personal: sandboxIsPersonal(sandboxName, env),
  }
}

/** The agent a path names, when it is one this host offers for sign-in (`ShuttleHost.harnesses`). */
function connectable(value: string, env: EngineEnv): ConnectableHarness {
  const harness = parseHarness(value)
  const found = offeredHarnesses(env).find((entry) => entry === harness)

  if (found === undefined || !vendorHarnessInfo(found).supported) {
    throw notFound('unknown harness')
  }

  return found
}

/** Why a sign-in process that stopped without a word did, in terms someone can act on. */
export function explainDeadRun(label: string, log: string): string {
  if (log.includes('Cannot find module') && log.includes('shuttle-bridge')) {
    return (
      `${label} sign-in could not start: this sandbox has no agent bridge. It was created from an ` +
      'image without one. Delete the sandbox in Daytona so it is recreated from the agent image ' +
      '(DAYTONA_SNAPSHOT), then try again.'
    )
  }

  const lastLine = log
    .trim()
    .split('\n')
    .findLast((line) => line.trim() !== '')

  return lastLine !== undefined && lastLine !== ''
    ? `${label} sign-in stopped before it started: ${lastLine.trim().slice(0, 300)}`
    : `${label} sign-in stopped before it started, and left no explanation.`
}

/**
 * Whether any agent is still signed in in the sandbox, by looking for its sign-in files without
 * reading them. A sandbox that cannot be asked counts as signed in, so nothing is deleted blind.
 */
async function anySignInLeft(sandbox: Pick<Places['sandbox'], 'exec'>): Promise<boolean> {
  for (const harness of CONNECTABLE_HARNESSES) {
    const files = vendorHarnessInfo(harness).credentialFiles

    if (files.length === 0) {
      continue
    }

    try {
      if ((await sandbox.exec(signInFilesPresent(files))).exitCode === 0) {
        return true
      }
    } catch {
      return true
    }
  }

  return false
}

/** Says why a connections request failed, where the reason is one someone can act on. */
const explainFailures = api.middleware(async ({ next }) => {
  try {
    return await next()
  } catch (cause) {
    if (cause instanceof ORPCError) {
      throw cause
    }

    if (cause instanceof CredentialsKeyMissingError) {
      throw new ORPCError('SERVICE_UNAVAILABLE', { message: cause.message, cause })
    }

    const message = cause instanceof Error ? cause.message : String(cause)

    if (message.includes('container-mode-required')) {
      throw new ORPCError('NOT_IMPLEMENTED', {
        message: 'Connecting a subscription needs SHUTTLE_WORKSPACE_MODE=container.',
        cause,
      })
    }

    throw new ORPCError('INTERNAL_SERVER_ERROR', { message, cause })
  }
})

/**
 * A sign-in is a person's own. A service acting through the host signs in to nothing and reads
 * no one's connections, so every route refuses it.
 */
const peopleOnly = api.middleware(async ({ context, next }) => {
  if (isServiceActorId(context.actor.userId)) {
    throw forbidden('connections belong to people, not services')
  }

  return next()
})

const connections = api.connections.use(peopleOnly).use(explainFailures)

type Places = ReturnType<typeof places>
type LoginBridgeEvent = Extract<BridgeEvent, { type: 'login_prompt' | 'login_done' }>

function isLoginEvent(event: BridgeEvent): event is LoginBridgeEvent {
  return event.type === 'login_prompt' || event.type === 'login_done'
}

/**
 * The models to offer for an agent. An agent that can list its own is asked at most once a day,
 * in the sign-in sandbox; the built-in list covers every case where it cannot be asked.
 */
async function vendorModels(
  harness: VendorHarnessId,
  deps: Pick<Places, 'sandbox' | 'credentials'>,
): Promise<readonly VendorModel[]> {
  if (!listsOwnModels(harness)) {
    return builtInVendorModels(harness)
  }

  const cached = await deps.credentials.getVendorCatalogue(harness)

  if (cached && Date.now() - cached.fetchedAt < CATALOGUE_TTL_MS) {
    return cached.models
  }

  try {
    const listed = parseVendorModels(await deps.sandbox.listAgentModels(harness))

    if (listed.length > 0) {
      return (await deps.credentials.putVendorCatalogue(harness, listed)).models
    }
  } catch {
    // No container, or a sandbox image from before the bridge could list models.
  }

  return cached?.models ?? builtInVendorModels(harness)
}

/** Daytona (and some containers) can report the bridge gone before its event file is visible. */
async function readLoginAftermath(
  loginId: string,
  offset: number,
  sandbox: Places['sandbox'],
): Promise<{ page: Awaited<ReturnType<typeof sandbox.readAgentEvents>>; log: string }> {
  let page = await sandbox.readAgentEvents(loginId, offset)
  let log = ''

  for (let attempt = 0; attempt < 5 && page.events.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    page = await sandbox.readAgentEvents(loginId, offset)
    log = (await sandbox.readAgentLog(loginId).catch(() => ({ log: '' }))).log

    if (page.events.length > 0 || log.trim() !== '') {
      break
    }
  }

  if (log.trim() === '') {
    log = (await sandbox.readAgentLog(loginId).catch(() => ({ log: '' }))).log
  }

  return { page, log }
}

async function followLogin(
  harness: VendorHarnessId,
  loginId: string,
  offset: number,
  deps: Pick<Places, 'sandbox' | 'credentials' | 'personal' | 'onMachine'> & { userId: string },
) {
  let page = await deps.sandbox.readAgentEvents(loginId, offset)
  let end = page.events.find(isTerminalBridgeEvent)

  // A sign-in writes nothing but its own events; anything else is left out rather than passed on.
  const progress = () => ({ ...page, events: page.events.filter(isLoginEvent) })

  // A bridge that fails immediately can exit before the sandbox filesystem shows its events.
  // Wait briefly so we surface the real login_done error instead of an empty log.
  if (end === undefined && page.events.length === 0) {
    const { state } = await deps.sandbox.agentRunState(loginId)

    if (state === 'exited' || state === 'missing') {
      const aftermath = await readLoginAftermath(loginId, offset, deps.sandbox)
      page = aftermath.page
      end = page.events.find(isTerminalBridgeEvent)

      if (end === undefined) {
        return {
          ...progress(),
          done: true,
          connected: false,
          error: explainDeadRun(vendorHarnessInfo(harness).label, aftermath.log),
        }
      }
    }
  }

  if (end?.type !== 'login_done' || !end.success) {
    return { ...progress(), connected: false }
  }

  const info = vendorHarnessInfo(harness)

  if (deps.personal) {
    // The sandbox is this person's own and keeps the sign-in on its disk. Shuttle only checks
    // that it is there, without reading it, and records that the agent is connected.
    const present = await deps.sandbox.exec(signInFilesPresent(info.credentialFiles))

    if (present.exitCode !== 0) {
      return {
        ...progress(),
        connected: false,
        error: `${info.label} reported success but left no sign-in in the sandbox.`,
      }
    }

    // Recorded only for the cloud. A machine's sign-in is found by looking on the machine, and
    // recording it here would show the agent as signed in in the cloud as well.
    if (!deps.onMachine) {
      await deps.credentials.putCredential(deps.userId, harness, {})
    }

    return { ...progress(), connected: true }
  }

  // The CLI is signed in inside this container only. Store its sign-in files so sessions, which
  // run in other containers, can use them.
  const { files } = await deps.sandbox.collectAgentFiles(storedSignInFiles(info))

  if (Object.keys(files).length === 0) {
    return {
      ...progress(),
      connected: false,
      error: `${info.label} reported success but left no sign-in files to store.`,
    }
  }

  await deps.credentials.putCredential(deps.userId, harness, { files })

  return { ...progress(), connected: true }
}

/** The connection routes, answering only for the agents the host offers. */
function connectionsRouter() {
  return {
    list: connections.list.handler(async ({ context }) => {
      const { env, actor } = context
      const { credentials, sandbox, onMachine: asksMachine } = places(context)
      const offered = offeredHarnesses(env)

      // Signed in in the cloud: recorded on the workspace run.
      const inCloud = new Map(
        (await credentials.listCredentials(actor.userId)).map((entry) => [
          entry.harness,
          entry.updatedAt,
        ]),
      )

      // Asked from the desktop app, also on this machine. There the sign-in is a file in the
      // machine's sandbox and nowhere else, so that is what is asked. A machine whose sandbox is
      // not running has none that can be used.
      const onMachine = asksMachine
        ? new Set(
            (
              await Promise.all(
                offered.map(async (harness) =>
                  (
                    await sandbox
                      .exec(signInFilesPresent(vendorHarnessInfo(harness).credentialFiles))
                      .catch(() => ({ exitCode: 1 }))
                  ).exitCode === 0
                    ? harness
                    : null,
                ),
              )
            ).filter((harness) => harness !== null),
          )
        : null

      return {
        machine: onMachine !== null,
        defaultHarness: (await credentials.getHarness()).harness,
        defaultTeam: (await credentials.getTeam()).team,
        mode: (await sandbox.getMode()).mode,
        canStore: Boolean(env.SHUTTLE_CREDENTIALS_KEY?.trim()),
        defaultsLocked: env.SESSION_DEFAULTS_LOCKED === true,
        // Only the agents this host offers. The parts show what is listed and nothing else.
        connections: offered.map((harness) => {
          const cloud = inCloud.has(harness)
          const local = onMachine ? onMachine.has(harness) : null

          return {
            harness,
            label: vendorHarnessInfo(harness).label,
            // Signed in somewhere: the agent can be picked, and runs where it is signed in.
            connected: cloud || local === true,
            cloud,
            local,
            updatedAt: inCloud.get(harness) ?? null,
          }
        }),
      }
    }),

    setDefault: connections.setDefault.handler(async ({ input, context }) => {
      // The host keeps the defaults for new sessions as they are (`lockSessionDefaults`).
      if (context.env.SESSION_DEFAULTS_LOCKED === true) {
        throw forbidden('the defaults for new sessions cannot be changed here')
      }

      const { credentials } = places(context)

      if (input.harness === undefined && input.team === undefined) {
        throw badRequest('unknown harness or invalid team')
      }

      // Only an agent the host offers can be what new sessions start on, or be on their team.
      if (input.harness !== undefined && !harnessOffered(context.env, input.harness)) {
        throw badRequest('unknown harness or invalid team')
      }

      // The shape is checked at the edge; this settles what a team must always hold true.
      const team = input.team === undefined ? null : parseTeam(input.team)

      if (team !== null && !teamOffered(context.env, team)) {
        throw badRequest('unknown harness or invalid team')
      }

      // The composer makes the agent a session is switched to the default as well, so what a
      // session refuses for want of a model key is refused here too.
      const unavailable =
        input.harness === 'shuttle'
          ? await ownLoopUnavailable(
              context.env,
              context.ports?.llm,
              workspaceRunId(context.env, context.actor.orgId),
            )
          : null

      if (unavailable !== null) {
        throw badRequest(unavailable)
      }

      // New sessions start with these. They are stored on the workspace run.
      return {
        defaultHarness:
          input.harness === undefined
            ? (await credentials.getHarness()).harness
            : (await credentials.setHarness(input.harness)).harness,
        defaultTeam:
          team !== null
            ? (await credentials.setTeam(team)).team
            : (await credentials.getTeam()).team,
      }
    }),

    disconnect: connections.disconnect.handler(async ({ input, context }) => {
      const harness = connectable(input.harness, context.env)
      const { credentials, sandbox, personal, onMachine } = places(context)

      // Where the sign-in lives in the person's sandbox, disconnecting deletes it there. One that
      // could not be deleted is still signed in, so nothing else is changed.
      if (personal) {
        const files = storedSignInFiles(vendorHarnessInfo(harness))
        const removal = await sandbox.exec(removeSignInFiles(files))

        if (removal.exitCode !== 0) {
          throw new Error(`could not remove the sign-in: ${removal.stderr.trim()}`)
        }
      }

      // A machine's sign-in was never recorded in the cloud, so the cloud one stays.
      if (onMachine) {
        return { removed: true }
      }

      const removed = await credentials.removeCredential(context.actor.userId, harness)

      // A person's cloud sandbox with no agent left signed in is stopped, and keeps its disk: it
      // holds the work of their sessions. Deleting that is `deleteMachine`. The sign-in is gone
      // either way, and one that did not stop now is stopped when it has been idle.
      if (personal && !(await anySignInLeft(sandbox))) {
        await sandbox.stop().catch((cause: unknown) => {
          console.warn('could not stop a sandbox with no agent signed in', cause)
        })
      }

      return { removed }
    }),

    machine: connections.machine.handler(async ({ context }) => {
      const { sandbox, personal, onMachine } = places(context)

      return { deletable: personal && !onMachine && (await sandbox.isDeletable()).deletable }
    }),

    deleteMachine: connections.deleteMachine.handler(async ({ context }) => {
      const { credentials, sandbox, sandboxName, personal, onMachine } = places(context)

      if (!personal || onMachine) {
        throw badRequest('there is no cloud machine of your own to delete here')
      }

      const result = await deleteMachine(context.env, sandbox, sandboxName)

      // The sign-ins were on its disk.
      if (result.deleted) {
        for (const harness of CONNECTABLE_HARNESSES) {
          await credentials.removeCredential(context.actor.userId, harness)
        }
      }

      return result
    }),

    models: connections.models.handler(async ({ input, context }) => {
      const harness = connectable(input.harness, context.env)

      return { harness, models: await vendorModels(harness, places(context)) }
    }),

    login: {
      start: connections.login.start.handler(async ({ input, context }) => {
        const harness = connectable(input.harness, context.env)

        if ((context.env.SHUTTLE_CREDENTIALS_KEY?.trim() ?? '') === '') {
          throw new CredentialsKeyMissingError()
        }

        const loginId = `login_${harness.replaceAll(/[^a-z0-9]/g, '-')}_${crypto.randomUUID()}`

        await places(context).sandbox.startAgentRun({
          runKey: loginId,
          mode: 'login',
          request: { harness },
        })

        return { loginId }
      }),

      follow: connections.login.follow.handler(async ({ input, context }) =>
        followLogin(connectable(input.harness, context.env), input.loginId, input.offset ?? 0, {
          ...places(context),
          userId: context.actor.userId,
        }),
      ),

      sendCode: connections.login.sendCode.handler(async ({ input, context }) => {
        connectable(input.harness, context.env)
        await places(context).sandbox.sendAgentInput(input.loginId, input.code)

        return { ok: true as const }
      }),

      cancel: connections.login.cancel.handler(async ({ input, context }) => {
        connectable(input.harness, context.env)
        await places(context).sandbox.stopAgentRun(input.loginId)

        return { ok: true as const }
      }),
    },
  }
}

/**
 * Signing in to coding agents with a person's own subscription: the routes under
 * `/workspace/connections` that the Connections page, the sign-in gate in the message box and the
 * agent picker call, and `/workspace/machine`, which says whether they have a machine of their own
 * to delete, and deletes it. They answer only for the agents the host offers
 * (`ShuttleHost.harnesses`).
 * Sign-in runs the vendor CLI in a sandbox; where sandboxes are personal that is always the
 * person's own (`user:<org>:<user>`), from the desktop app it is the machine's, and otherwise one
 * kept for the person (`connections:<org>:<user>`). A finished sign-in is stored encrypted with
 * `SHUTTLE_CREDENTIALS_KEY`, so the host has to set it, and the host's identity port has to
 * resolve a person: each sign-in is theirs alone, and a service acting for the organization is
 * refused.
 */
export function connectionsApi(): ApiModule {
  const handle = apiHandler({ connections: connectionsRouter() })

  return {
    name: 'connections',
    claims: (pathname) => /^\/workspace\/(?:connections(?:\/|$)|machine$)/.test(pathname),
    handle: (context) => handle(context),
  }
}
