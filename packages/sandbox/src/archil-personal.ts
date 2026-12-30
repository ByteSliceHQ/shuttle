import { z } from 'zod'

import type { CarryInRequest, CarryOutRequest } from '../bridge/carry'
import { AGENT_BRIDGE_DIR, syncAgentBridge, type AgentBridgeInstall } from './agent-bridge'
import {
  archilLabelValue,
  archilReplacementName,
  ensureArchilSandbox,
  IMAGE_LABEL,
  removeArchilSandbox,
  SANDBOX_HOME,
  shuttleLabels,
  SIGN_IN_PATHS,
  startArchilSandbox,
  type SandboxLifecycle,
  type SandboxRemoval,
} from './archil'
import type { ArchilClient, ArchilCreateRequest, ArchilSandbox } from './archil-client'
import { archilHost } from './archil-host'

/**
 * Keeps a person's sandbox on the deployment's image.
 *
 * Archil never changes the image of a sandbox, so one made from an earlier image is replaced: a new
 * sandbox is made from the current image, the person's files are carried over to it, and the old
 * one is deleted. It happens only when the old one is found down and has to be started from its disk
 * (`DOWN`), so nothing is ever running in it. One that is running is never replaced.
 *
 * The old sandbox is the person's until it is deleted, and it is deleted only once every byte is
 * known to have arrived. The new one's labels name the sandbox it is to replace
 * (`REPLACES_LABEL`): while that one still exists, the new one is not finished, is never used, and
 * is deleted when it is next seen. So a replacement cut short anywhere leaves the person with the
 * sandbox they had.
 */

/** On a sandbox made to replace another: the id of the one it replaces. */
export const REPLACES_LABEL = 'shuttle.replaces'

/** What is read of a sandbox to tell whose it is. A host's own Archil client can supply it. */
export interface LabelledSandbox {
  readonly id: string
  readonly status: string
  readonly labels: Readonly<Record<string, string>>
}

/** The labels to list a person's sandboxes by, for `currentPersonalSandbox`. */
export function personalSandboxLabels(shuttleName: string): Readonly<Record<string, string>> {
  return shuttleLabels(shuttleName, 'personal')
}

/**
 * States with nothing running that starting would keep: Shuttle's idle stop, a guest that shut down,
 * and Archil's pause at the session limit, whose memory a cold start discards.
 */
const DOWN = new Set(['stopped', 'exited', 'paused'])

/** Whether the sandbox is gone, or on its way out with nothing that can stop it. */
function isGone(sandbox: Pick<LabelledSandbox, 'status'>): boolean {
  return sandbox.status === 'deleted' || sandbox.status === 'deleting'
}

function sorted<S extends LabelledSandbox>(sandboxes: readonly S[]) {
  const live = sandboxes.filter((sandbox) => !isGone(sandbox))
  const ids = new Set(live.map((sandbox) => archilLabelValue(sandbox.id)))

  const unfinished = (sandbox: S) => {
    const replaces = sandbox.labels[REPLACES_LABEL]

    return replaces !== undefined && ids.has(replaces)
  }

  return {
    current: live.find((sandbox) => !unfinished(sandbox)) ?? null,
    unfinished: live.filter(unfinished),
  }
}

/**
 * The sandbox a person works in, of those listed by `personalSandboxLabels`. There can be two for
 * the moment it takes to replace one. Null when they have none.
 */
export function currentPersonalSandbox<S extends LabelledSandbox>(
  sandboxes: readonly S[],
): S | null {
  return sorted(sandboxes).current
}

type PersonalClient = SandboxLifecycle & SandboxRemoval & Pick<ArchilClient, 'listSandboxes'>

/** The person's sandbox, looked up at Archil. Null when they have none. */
export async function findPersonalSandbox(
  client: Pick<ArchilClient, 'listSandboxes'>,
  shuttleName: string,
): Promise<ArchilSandbox | null> {
  return currentPersonalSandbox(await client.listSandboxes(personalSandboxLabels(shuttleName)))
}

/** Deletes every sandbox the person has, an unfinished replacement included. */
export async function deletePersonalSandboxes(
  client: Pick<PersonalClient, 'listSandboxes' | keyof SandboxRemoval>,
  shuttleName: string,
): Promise<void> {
  const { current, unfinished } = sorted(
    await client.listSandboxes(personalSandboxLabels(shuttleName)),
  )

  // The unfinished ones first: with the sandbox it replaces gone, one would count as finished.
  for (const sandbox of [...unfinished, ...(current === null ? [] : [current])]) {
    await removeArchilSandbox(client, sandbox)
  }
}

function reasonOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** How a person's sandbox is replaced. */
export interface Replacement {
  /** Whether to replace it now. Asked only when it could be. */
  allowed(): Promise<boolean>
  /** Carries the person's files over. Resolves only when all of them are known to have arrived. */
  carry(from: ArchilSandbox, to: ArchilSandbox): Promise<void>
  /** The replacement failed, and the person keeps the sandbox they had. */
  failed(reason: string): Promise<void>
}

/**
 * The person's running sandbox: the one they have, started when it had stopped, or a new one when
 * they have none. One found down that was made from another image than `request`'s is replaced.
 */
export async function ensurePersonalSandbox(
  client: PersonalClient,
  shuttleName: string,
  request: ArchilCreateRequest,
  replacement: Replacement,
  pauseMs = 1000,
): Promise<ArchilSandbox> {
  const { current, unfinished } = sorted(
    await client.listSandboxes(personalSandboxLabels(shuttleName)),
  )

  if (current === null) {
    return ensureArchilSandbox(client, request, pauseMs)
  }

  // A list may lag behind a deletion, and an unfinished sandbox is told by the one it replaces.
  // Asked for by its id, that one is known to be there before anything else is deleted.
  const standing = unfinished.length === 0 ? current : await client.getSandbox(current.id)

  if (standing === null || isGone(standing)) {
    const [finished] = unfinished

    return finished === undefined
      ? ensureArchilSandbox(client, request, pauseMs)
      : started(client, finished, request, pauseMs)
  }

  let clear = true

  for (const sandbox of unfinished) {
    try {
      await removeArchilSandbox(client, sandbox)
    } catch (cause) {
      clear = false
      console.warn(`Archil sandbox ${sandbox.name}: could not delete it: ${reasonOf(cause)}`)
    }
  }

  const replace =
    clear &&
    DOWN.has(standing.status) &&
    standing.labels[IMAGE_LABEL] !== request.labels[IMAGE_LABEL] &&
    (await replacement.allowed())

  const sandbox = await started(client, standing, request, pauseMs)

  // Another id means it was deleted meanwhile and made again, from the current image.
  return replace && sandbox.id === standing.id
    ? replaced(client, shuttleName, sandbox, request, replacement, pauseMs)
    : sandbox
}

async function started(
  client: PersonalClient,
  sandbox: ArchilSandbox,
  request: ArchilCreateRequest,
  pauseMs: number,
): Promise<ArchilSandbox> {
  return (
    (await startArchilSandbox(client, sandbox, pauseMs)) ??
    ensureArchilSandbox(client, request, pauseMs)
  )
}

/** The sandbox that took the place of `old`, or `old`, running, when that did not work out. */
async function replaced(
  client: PersonalClient,
  shuttleName: string,
  old: ArchilSandbox,
  request: ArchilCreateRequest,
  replacement: Replacement,
  pauseMs: number,
): Promise<ArchilSandbox> {
  let next: ArchilSandbox | null = null

  const giveUp = async (cause: unknown) => {
    if (next !== null) {
      // Left behind, it is deleted the next time the person's sandbox is looked for.
      await removeArchilSandbox(client, next).catch(() => {})
    }

    await replacement.failed(reasonOf(cause))
  }

  try {
    next = await client.createSandbox({
      ...request,
      name: archilReplacementName(shuttleName, request.image),
      labels: { ...request.labels, [REPLACES_LABEL]: archilLabelValue(old.id) },
    })

    if (next.status !== 'running') {
      throw new Error(`the new sandbox is ${next.status}`)
    }

    await replacement.carry(old, next)
  } catch (cause) {
    await giveUp(cause)

    return old
  }

  try {
    await removeArchilSandbox(client, old)
  } catch (cause) {
    // The answer may have been lost on its way back, so what happened is looked up. When that
    // fails too, neither is touched: the labels say which one is the person's.
    const left = await client.getSandbox(old.id)

    if (left !== null && !isGone(left)) {
      await giveUp(cause)

      return started(client, left, request, pauseMs)
    }
  }

  return next
}

/** What a person's sandbox carries over: its home, sign-ins included, and the sessions' files. */
const CARRIED = [SANDBOX_HOME, '/workspace']

/**
 * What stays behind: the record of which repositories' setup has run. A setup may have installed
 * packages outside what is carried, so it runs again, as it does when a session changes sandbox.
 */
const LEFT_BEHIND = ['/workspace/.shuttle/setup']

/** The port the old sandbox serves the files on, for the few seconds it takes. */
const CARRY_PORT = 49_817

/** The longest a carry may take. A person is waiting for their sandbox meanwhile. */
const CARRY_TIMEOUT_MS = 5 * 60_000

/** How the two sandboxes reach each other. Tests, where both are on one machine, change it. */
export interface CarryRoute {
  /** The directory that stands for `/`. */
  readonly root: string
  readonly port: number
  url(hostname: string): string
  readonly timeoutMs: number
}

export const CARRY_ROUTE: CarryRoute = {
  root: '/',
  port: CARRY_PORT,
  url: (hostname) => `https://${hostname}/`,
  timeoutMs: CARRY_TIMEOUT_MS,
}

const reportSchema = z.object({ bytes: z.number(), sha256: z.string() })

/** Paths under the root, as `tar` is given them. */
function underRoot(paths: readonly string[]): string[] {
  return paths.map((path) => path.replace(/^\/+/, ''))
}

/**
 * Carries a person's files from one of their sandboxes to the other. The new sandbox fetches them
 * from the old one, through a private port token of the old one's. Shuttle starts both ends and
 * compares what they report, and is never handed a file.
 */
export async function carryPersonalFiles(
  client: Pick<ArchilClient, 'processes' | 'createPortToken'>,
  from: ArchilSandbox,
  to: ArchilSandbox,
  install: AgentBridgeInstall | null,
  route: CarryRoute = CARRY_ROUTE,
): Promise<void> {
  const ends = [client.processes(from.id), client.processes(to.id)] as const

  const hosts = [
    archilHost(ends[0], { personal: true }),
    archilHost(ends[1], { personal: true }),
  ] as const

  const bridge = `${install?.dir ?? AGENT_BRIDGE_DIR}/main.ts`

  const run = async (
    host: (typeof hosts)[number],
    args: readonly string[],
    input: CarryOutRequest | CarryInRequest,
  ) => {
    // The request goes on stdin: the token in it must not show in a list of processes.
    const output = await (
      await host.exec(['node', bridge, ...args, '--root', route.root], {
        stdin: new Blob([JSON.stringify(input)]).stream(),
      })
    ).output()

    if (output.exitCode !== 0) {
      const said = new TextDecoder().decode(output.stderr).trim()

      throw new Error(`${args[0] ?? ''} failed: ${said.slice(-500)}`)
    }

    return reportSchema.parse(JSON.parse(new TextDecoder().decode(output.stdout)))
  }

  const carry = async () => {
    if (install !== null) {
      // Either image's own bridge may be too old to know how.
      await Promise.all(hosts.map((host) => syncAgentBridge(host, install)))
    }

    const access = await client.createPortToken(from.id, route.port, '10m')

    const [sent, received] = await Promise.all([
      run(hosts[0], ['carry-out', '--port', String(route.port)], {
        paths: underRoot(CARRIED),
        leave: underRoot(LEFT_BEHIND),
      }),
      run(hosts[1], ['carry-in'], {
        url: route.url(access.hostname),
        token: access.token,
        theirs: underRoot(SIGN_IN_PATHS),
      }),
    ])

    if (sent.bytes !== received.bytes || sent.sha256 !== received.sha256) {
      throw new Error(
        `${String(sent.bytes)} bytes were sent and ${String(received.bytes)} arrived, or not the same ones`,
      )
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    await Promise.race([
      carry(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`the files took longer than ${String(route.timeoutMs / 1000)} seconds`))
        }, route.timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
    ends[0].close()
    ends[1].close()
  }
}
