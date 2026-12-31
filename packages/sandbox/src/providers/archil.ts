import { z } from 'zod'

import { AGENT_BRIDGE_DIR, syncAgentBridge, type AgentBridgeInstall } from '../agent-bridge'
import { agentBridge } from '../agent-bridge.gen'
import {
  archilClientFor,
  archilSandboxName,
  deleteArchilSandbox,
  hostMachineName,
  ensureArchilSandbox,
  hostSandboxRequest,
  IMAGE_LABEL,
  openArchilTerminal,
  personalSandboxRequest,
  pinnedConfigDirsCommand,
  proxyArchilPreview,
  type PortAccess,
} from '../archil'
import type { ArchilSandboxSpec } from '../archil'
import {
  ArchilApiError,
  type ArchilClient,
  type ArchilCreateRequest,
  type ArchilSandbox,
} from '../archil-client'
import { ArchilTimeoutError, within } from '../archil-deadline'
import { archilHost } from '../archil-host'
import {
  CARRY_ROUTE,
  carryPersonalFiles,
  deletePersonalSandboxes,
  ensurePersonalSandbox,
  findPersonalSandbox,
  type CarryRoute,
  type Replacement,
} from '../archil-personal'
import type {
  AttachOptions,
  SandboxProcesses,
  SandboxProcess,
  StartOptions,
} from '../archil-process'
import { ContainerWorkspace } from '../container-workspace'
import type { SandboxEnv } from '../env'
import type { SandboxHost } from '../host'
import { personalSandboxesAllowed, sandboxIsPersonal } from '../names'
import { previewUnavailableResponse } from '../preview-proxy'
import type { Workspace } from '../workspace'
import type { SandboxMachine, SandboxProvider } from './types'

/** How long a sandbox is assumed to still be running before it is checked again. */
const RECHECK_MS = 60_000

/** How long an answer to "is it running?" is reused. The Files tab asks every few seconds. */
const PEEK_MS = 10_000

/** Time without a command, a terminal or a preview before Shuttle stops the sandbox. */
export const ARCHIL_IDLE_MS = 30 * 60_000

/** How long a port token lives. A fresh one is minted a while before it runs out. */
const PORT_TOKEN_TTL = '1h'
const PORT_TOKEN_MARGIN_MS = 5 * 60_000

/** How long after a person's sandbox could not be replaced before it is tried again. */
const REPLACE_AGAIN_MS = 24 * 60 * 60_000

/** Where the last failure to replace a person's sandbox is kept. */
const REPLACE_FAILED_KEY = 'archil.replace-failed'

const replaceFailedSchema = z.object({ image: z.string(), at: z.number() })

type ReplaceFailed = z.infer<typeof replaceFailedSchema>

/** The parts of a Durable Object's storage this provider uses: its alarm, and one record. */
export interface MachineStorage {
  get(key: string): Promise<ReplaceFailed | undefined>
  put(key: string, value: ReplaceFailed): Promise<void>
  setAlarm(scheduledTime: number): Promise<void>
  deleteAlarm(): Promise<void>
}

/**
 * An Archil sandbox named after the Durable Object. A person's keeps its disk when it stops; it is
 * stopped by this object's alarm after `ARCHIL_IDLE_MS` without use, and never paused. When it is
 * next used and the deployment's image has changed, it is replaced (`archil-personal.ts`).
 */
export class ArchilMachine implements SandboxMachine {
  readonly kind = 'container'
  private readonly personal: boolean
  private client: ArchilClient | null = null
  private known: { sandbox: ArchilSandbox; checkedAt: number } | null = null
  private connecting: Promise<ArchilSandbox> | null = null
  private running: { sandboxId: string; processes: SandboxProcesses } | null = null
  private peeked: { awake: boolean; at: number } | null = null
  /** The pinned config directories made on the running sandbox, once per start. */
  private pinned: Promise<void> | null = null
  private bridged: Promise<void> | null = null
  private containerWs: ContainerWorkspace | null = null
  private readonly portAccess = new Map<number, PortAccess & { expiresAt: number }>()
  /** Commands and terminals in flight. While any is, the sandbox is not idle. */
  private active = 0
  /**
   * When the sandbox was last used through this object, zero before that. The object is put away
   * when nothing calls it, and its alarm then finds a new one: that one has seen no use, and the
   * alarm it was woken by was set from the last there was.
   */
  private lastActivity = 0
  private alarmAt = 0

  constructor(
    private readonly storage: MachineStorage,
    private readonly env: SandboxEnv,
    private readonly name: string,
    clientFor: (env: SandboxEnv) => ArchilClient = archilClientFor,
    /** The bridge put in the sandbox before anything runs there; null leaves the image's. */
    private readonly bridge: AgentBridgeInstall | null = {
      bridge: agentBridge,
      dir: AGENT_BRIDGE_DIR,
    },
    private readonly route: CarryRoute = CARRY_ROUTE,
  ) {
    this.personal = sandboxIsPersonal(name, env)
    this.clientFor = clientFor
  }

  private readonly clientFor: (env: SandboxEnv) => ArchilClient

  private archil(): ArchilClient {
    this.client ??= this.clientFor(this.env)

    return this.client
  }

  /** The machine the host chose for this sandbox, or null when it is a person's own. */
  private hostSpec(): ArchilSandboxSpec | null {
    if (this.personal) {
      return null
    }

    const spec = this.env.ARCHIL_SANDBOXES?.sandboxFor(this.name) ?? null

    if (spec === null) {
      throw new Error(
        `Archil sandbox ${this.name} is not a person's own, and the host gave no machine for it (ARCHIL_SANDBOXES)`,
      )
    }

    return spec
  }

  /** What this sandbox is made from: a person's machine, or the one the host chose. */
  private request(): ArchilCreateRequest {
    if (this.personal && !personalSandboxesAllowed(this.env)) {
      throw new Error(
        `This deployment keeps no person's own sandbox, so ${this.name} is not made (SHUTTLE_PERSONAL_SANDBOXES is off)`,
      )
    }

    const spec = this.hostSpec()

    return spec === null
      ? personalSandboxRequest(this.env, this.name)
      : hostSandboxRequest(spec, this.name)
  }

  /** What Archil has of this sandbox now, or null. Looking never makes or starts one. */
  private find(): Promise<ArchilSandbox | null> {
    return this.personal
      ? findPersonalSandbox(this.archil(), this.name)
      : this.archil().findSandbox(this.machineName())
  }

  /**
   * A host's machine's name at Archil: its choice, else the one made from the sandbox's name. A
   * person's is found by its labels, since its name changes when it is replaced.
   */
  private machineName(): string {
    const spec = this.env.ARCHIL_SANDBOXES?.sandboxFor(this.name) ?? null

    return spec === null ? archilSandboxName(this.name) : hostMachineName(spec, this.name)
  }

  /** How long the sandbox may go unused before it is stopped. */
  private idleMs(): number {
    const seconds = this.personal
      ? undefined
      : this.env.ARCHIL_SANDBOXES?.sandboxFor(this.name)?.idleStopSeconds

    return seconds === undefined ? ARCHIL_IDLE_MS : seconds * 1000
  }

  /** The sandbox, found, started or made. */
  private async ensure(): Promise<ArchilSandbox> {
    const request = this.request()

    return this.personal
      ? ensurePersonalSandbox(this.archil(), this.name, request, this.replacement(request))
      : ensureArchilSandbox(this.archil(), request)
  }

  /** How a person's sandbox is replaced by one made from the deployment's image. */
  private replacement(request: ArchilCreateRequest): Replacement {
    const image = request.labels[IMAGE_LABEL] ?? ''

    return {
      allowed: async () => {
        const failed = replaceFailedSchema.safeParse(await this.storage.get(REPLACE_FAILED_KEY))

        return !(
          failed.success &&
          failed.data.image === image &&
          Date.now() - failed.data.at < REPLACE_AGAIN_MS
        )
      },
      carry: async (from, to) => {
        // Counted as use, so the idle alarm does not stop the sandbox in the middle.
        this.activity('started')

        try {
          await carryPersonalFiles(this.archil(), from, to, this.bridge, this.route)
          console.info(`Archil sandbox ${this.name}: carried its files to one made from ${image}`)
        } finally {
          this.activity('ended')
        }
      },
      failed: async (reason) => {
        console.error(
          `Archil sandbox ${this.name}: could not replace it with one made from ${image}, so it stays as it is: ${reason}`,
        )

        await this.storage.put(REPLACE_FAILED_KEY, { image, at: Date.now() })
      },
    }
  }

  /** The sandbox, started if it had stopped. Checked once a minute. */
  private async sandbox(): Promise<ArchilSandbox> {
    const known = this.known

    if (known && Date.now() - known.checkedAt < RECHECK_MS) {
      return known.sandbox
    }

    // Many requests at once share one wake-up.
    this.connecting ??= this.ensure()
      .then((sandbox) => {
        // Another sandbox than before: nothing known of the last one holds for it.
        if (known !== null && known.sandbox.id !== sandbox.id) {
          this.forget()
        }

        this.known = { sandbox, checkedAt: Date.now() }
        // It is running now: an earlier look that found it asleep no longer holds.
        this.peeked = { awake: true, at: Date.now() }

        return sandbox
      })
      .finally(() => {
        this.connecting = null
      })

    return this.connecting
  }

  /** The running sandbox's processes, on connections that last as long as it runs. */
  private async processes(): Promise<SandboxProcesses> {
    const sandbox = await this.sandbox()

    if (this.running?.sandboxId !== sandbox.id) {
      this.running?.processes.close()
      this.running = { sandboxId: sandbox.id, processes: this.archil().processes(sandbox.id) }
    }

    return this.running.processes
  }

  /** Forgets what is known of the running sandbox, so the next use looks again. */
  private forget(): void {
    this.known = null
    this.peeked = null
    this.pinned = null
    this.bridged = null
    this.running?.processes.close()
    this.running = null
    this.portAccess.clear()
  }

  /**
   * Runs `use` against the sandbox's processes. When Archil says the sandbox is not running (it
   * stopped since it was last checked), it is started and `use` runs once more: the first try
   * was refused before anything ran.
   */
  private async awake<T>(use: (processes: SandboxProcesses) => Promise<T>): Promise<T> {
    this.touch()

    const ready = async () => {
      const processes = await this.processes()

      await this.pinDirs(processes)
      await this.syncBridge(processes)

      return processes
    }

    try {
      return await use(await ready())
    } catch (cause) {
      if (!(cause instanceof ArchilApiError && cause.status === 409)) {
        throw cause
      }

      this.forget()

      return use(await ready())
    }
  }

  /**
   * Waits for one of the things done before the first command, which every other command waits for
   * too. One that never ends gives its connection up, so the next command is not sent on it.
   */
  private async prepared<T>(
    processes: SandboxProcesses,
    what: string,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await within(this.archil().limits.prepareMs, what, work)
    } catch (cause) {
      if (cause instanceof ArchilTimeoutError) {
        processes.abandon(cause)
      }

      throw cause
    }
  }

  /**
   * Makes the config directories a person's sandbox pins (`PINNED_CONFIG_ENV`), once each time
   * it is found running, before anything runs there. A host's sandbox pins none. A failure is
   * logged and never fails the command it came before: the vendor that needs a missing directory
   * says so itself. One that never reached the sandbox is tried again before the next command.
   */
  private async pinDirs(processes: SandboxProcesses): Promise<void> {
    if (!this.personal) {
      return
    }

    this.pinned ??= (async () => {
      try {
        const exit = await this.prepared(processes, 'make the config directories', async () => {
          const made = await processes.run(pinnedConfigDirsCommand())

          await made.closeStdin()

          return made.wait()
        })

        if (exit.exitCode !== 0) {
          console.warn(
            `Archil sandbox ${this.name}: could not make the pinned config directories (${exit.status}, exit ${String(exit.exitCode)})`,
          )
        }
      } catch (cause) {
        this.pinned = null

        console.warn(
          `Archil sandbox ${this.name}: could not make the pinned config directories: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
      }
    })()

    await this.pinned
  }

  /**
   * Puts the agent bridge this package was built with in the sandbox, once each time it is found
   * running, before anything runs there. A sandbox kept across releases (a person's own, or one
   * stopped and started again) otherwise keeps the bridge of the image it was made from, and its
   * agents never get a newer bridge's tools. Like `pinDirs`, a failure is logged, never fails the
   * command it came before, and is tried again before the next one.
   */
  private async syncBridge(processes: SandboxProcesses): Promise<void> {
    const install = this.bridge

    if (install === null) {
      return
    }

    this.bridged ??= (async () => {
      try {
        // The machine's own processes, not `host()`: that would come back here.
        const host = archilHost(processes, { personal: false })

        const synced = await this.prepared(processes, 'put the agent bridge in place', () =>
          syncAgentBridge(host, install),
        )

        if (synced === 'written') {
          console.info(
            `Archil sandbox ${this.name}: put agent bridge ${install.bridge.digest} in place`,
          )
        }
      } catch (cause) {
        this.bridged = null

        console.warn(
          `Archil sandbox ${this.name}: could not put the agent bridge in place: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
      }
    })()

    await this.bridged
  }

  async host(): Promise<SandboxHost> {
    // Connected here so a sandbox that cannot start fails now, not on first use.
    await this.sandbox()

    return archilHost(
      {
        run: (command: string, options?: StartOptions): Promise<SandboxProcess> =>
          this.awake((processes) => processes.run(command, options)),
        // A command is followed again only on the machine it runs on, never one started for it.
        attach: async (processId: string, options: AttachOptions): Promise<SandboxProcess> => {
          this.touch()

          return (await this.processes()).attach(processId, options)
        },
      },
      { personal: this.personal, activity: (change) => this.activity(change) },
    )
  }

  async workspace(): Promise<Workspace> {
    this.containerWs ??= new ContainerWorkspace(() => this.host(), this.env)

    return this.containerWs
  }

  /** Asking never starts the sandbox. */
  async isAwake(): Promise<boolean> {
    const known = this.peeked

    if (known && Date.now() - known.at < PEEK_MS) {
      return known.awake
    }

    const sandbox = await this.find()
    const awake = sandbox?.status === 'running'

    this.peeked = { awake, at: Date.now() }

    return awake
  }

  async exists(): Promise<boolean> {
    return (await this.find()) !== null
  }

  async terminal(request: Request): Promise<Response> {
    const host = await this.host()

    const directoryExists = async (path: string) =>
      (await (await host.exec(['test', '-d', path])).output()).exitCode === 0

    this.activity('started')

    try {
      return await this.awake((processes) =>
        openArchilTerminal(request, processes, directoryExists, () => this.activity('ended')),
      )
    } catch (cause) {
      this.activity('ended')

      throw cause
    }
  }

  /** A preview request, through a private port token held here. */
  async preview(request: Request, port: number): Promise<Response> {
    this.touch()

    // Split in case the request has to be sent twice; a body can only be read once.
    const [body, again] = request.body === null ? [null, null] : request.body.tee()

    try {
      const send = (outgoing: Request) => this.archil().sendToPort(outgoing)
      const response = await proxyArchilPreview(request, await this.access(port), body, send)

      // A token that was revoked or ran out early: mint another and send the request again.
      if (response.status !== 401) {
        void again?.cancel().catch(() => {})

        return response
      }

      void response.body?.cancel().catch(() => {})
      this.portAccess.delete(port)

      return await proxyArchilPreview(request, await this.access(port), again, send)
    } catch {
      return previewUnavailableResponse(request, port)
    }
  }

  private async access(port: number): Promise<PortAccess> {
    const held = this.portAccess.get(port)

    if (held && held.expiresAt - Date.now() > PORT_TOKEN_MARGIN_MS) {
      return held
    }

    const sandbox = await this.sandbox()
    const token = await this.archil().createPortToken(sandbox.id, port, PORT_TOKEN_TTL)

    const access = {
      hostname: token.hostname,
      token: token.token,
      expiresAt: token.expiresAt ?? Number.POSITIVE_INFINITY,
    }

    this.portAccess.set(port, access)

    return access
  }

  private activity(change: 'started' | 'ended'): void {
    this.active = Math.max(0, this.active + (change === 'started' ? 1 : -1))
    this.touch()
  }

  /** Marks the sandbox as used now, and moves the idle alarm out when it is due soon. */
  private touch(): void {
    this.lastActivity = Date.now()

    const due = this.lastActivity + this.idleMs()

    // Moved at most once a minute: every command touches it.
    if (due - this.alarmAt < 60_000) {
      return
    }

    this.alarmAt = due
    void this.storage.setAlarm(due).catch(() => {})
  }

  /**
   * The idle alarm. A sandbox in use, or used within its idle time (`ARCHIL_IDLE_MS` unless the
   * host says), is looked at again later; any other is stopped. It keeps its disk. It is never
   * paused, which would keep its memory.
   */
  async alarm(): Promise<void> {
    const now = Date.now()
    const idle = this.idleMs()

    if (this.active > 0 || now - this.lastActivity < idle) {
      this.alarmAt = Math.max(now, this.lastActivity) + idle
      await this.storage.setAlarm(this.alarmAt)

      return
    }

    await this.stopNow()
  }

  private async stopNow(): Promise<void> {
    const sandbox = await this.find()

    this.forget()
    this.alarmAt = 0

    if (sandbox?.status === 'running' || sandbox?.status === 'pending') {
      await this.archil().stopSandbox(sandbox.id)
    }
  }

  /** Stops the sandbox without waiting for it to be idle, unless something is open in it. */
  async stop(): Promise<boolean> {
    await this.connecting?.catch(() => {})

    if (this.active > 0) {
      return false
    }

    await this.stopNow()

    return true
  }

  /** Deletes the sandbox and its disk, and checks that it is gone. */
  async destroy(): Promise<boolean> {
    // One being made or replaced right now would outlive this.
    await this.connecting?.catch(() => {})

    if (this.active > 0) {
      return false
    }

    this.forget()
    await this.storage.deleteAlarm()
    this.alarmAt = 0

    if (this.personal) {
      await deletePersonalSandboxes(this.archil(), this.name)
    } else {
      await deleteArchilSandbox(this.archil(), this.machineName())
    }

    return true
  }

  async describe() {
    return {
      online: await this.isAwake(),
      backend: { id: 'archil', label: 'Archil', isolation: 'microVM' },
    }
  }
}

export const archilProvider: SandboxProvider = {
  id: 'archil',
  location: 'cloud',
  open: ({ ctx, env, name }) => new ArchilMachine(ctx.storage, env, name),
}
