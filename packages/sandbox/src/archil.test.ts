import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AgentBridgeInstall } from './agent-bridge'
import {
  archilImage,
  archilSandboxName,
  checkMounts,
  deleteArchilSandbox,
  ensureArchilSandbox,
  archilLabelValue,
  hostMachineName,
  hostSandboxRequest,
  isSignInPath,
  personalEgress,
  personalSandboxRequest,
  PINNED_CONFIG_ENV,
  pinnedConfigDirsCommand,
  type ArchilSandboxSpec,
} from './archil'
import { ArchilClient } from './archil-client'
import { archilHost } from './archil-host'
import { ProcessConnectionLost, type SandboxProcess, type SandboxProcesses } from './archil-process'
import {
  personalSandboxesAllowed,
  providerIdForSandbox,
  sandboxesArePersonal,
  sandboxIsPersonal,
} from './names'
import { ARCHIL_IDLE_MS, ArchilMachine } from './providers/archil'
import { failureOf } from './test-failure'
import { FakeArchil } from './testing/archil-fake'
import { fakeEnv } from './testing/fake-env'
import { machineStorage } from './testing/machine-storage'

const DIGEST = `registry.example.com/shuttle-sandbox@sha256:${'a'.repeat(64)}`
const PERSON = 'user:org_1:user_1'

const env = fakeEnv({
  SHUTTLE_WORKSPACE_MODE: 'archil',
  ARCHIL_API_KEY: 'archil-test-key',
  ARCHIL_REGION: 'aws-us-east-1',
  ARCHIL_IMAGE: DIGEST,
})

const decoder = new TextDecoder()

/** Calls Shuttle must never make to Archil. */
function forbiddenCalls(fake: FakeArchil) {
  return fake.calls.filter((call) => {
    const path = call.path.split('?')[0] ?? ''

    return (
      path.endsWith('/fork') ||
      path.endsWith('/pause') ||
      path.endsWith('/resume') ||
      path.endsWith('/network') ||
      path.includes('/ports') ||
      (call.body?.includes('checkpoint') ?? false)
    )
  })
}

/** A mount at `path`, checked. */
function mountAt(path: string) {
  return () => checkMounts([{ diskId: 'dsk-0123456789abcdef', path }])
}

async function running() {
  const fake = new FakeArchil()
  const client = fake.client()
  const sandbox = await ensureArchilSandbox(client, personalSandboxRequest(env, PERSON), 1)

  return { fake, client, sandbox, processes: client.processes(sandbox.id) }
}

async function hostFor(personal: boolean) {
  const fake = new FakeArchil()
  const client = fake.client()
  const sandbox = await ensureArchilSandbox(client, personalSandboxRequest(env, PERSON), 1)
  const disk = fake.sandboxes.get(sandbox.id)?.disk ?? ''

  return { fake, disk, host: archilHost(client.processes(sandbox.id), { personal }) }
}

/**
 * A host whose sandbox's connection closes as the host makes call number `at` (from 0) that sends
 * input or end of input. The socket is closed and its close event still waiting when the call
 * is made, so the send itself is what finds the connection gone.
 */
async function hostLosingInput(at: number) {
  const { fake, processes, sandbox } = await running()
  const attaches: number[] = []
  let calls = 0

  const lose = () => {
    if (calls === at) {
      fake.dropConnections(sandbox.id)
    }

    calls += 1
  }

  const losing = (process: SandboxProcess): SandboxProcess => ({
    id: process.id,
    write: (data) => {
      lose()

      return process.write(data)
    },
    closeStdin: () => {
      lose()

      return process.closeStdin()
    },
    wait: () => process.wait(),
    cursor: () => process.cursor(),
    detach: () => process.detach(),
  })

  const host = archilHost(
    {
      run: async (command, options) => losing(await processes.run(command, options)),
      attach: async (id, options) => {
        attaches.push(options.offset)

        return losing(await processes.attach(id, options))
      },
    },
    { personal: false },
  )

  return { host, attaches, fake }
}

/** Tests leave the image's bridge alone unless they say so: the fake runs commands on this machine. */
function machine(
  fake: FakeArchil,
  storage = machineStorage(),
  name = PERSON,
  settings = env,
  bridge: AgentBridgeInstall | null = null,
) {
  return new ArchilMachine(storage, settings, name, () => fake.client(), bridge)
}

describe('names and settings', () => {
  test('archil is the provider for the deployment, and per person', () => {
    expect(providerIdForSandbox(PERSON, env)).toBe('archil')
    expect(sandboxesArePersonal(env)).toBe(true)
    expect(sandboxIsPersonal(PERSON, env)).toBe(true)
    // A sandbox the host runs on its own key.
    expect(sandboxIsPersonal('run:abc', env)).toBe(false)
  })

  test('sandbox names are deterministic and fit Archil', () => {
    const long = `user:org_01jzzzzzzzzzzzzzzzzzzzzzzz:user_01jzzzzzzzzzzzzzzzzzzzzzzz`
    const name = archilSandboxName(long)

    expect(name).toBe(archilSandboxName(long))
    expect(name.length).toBeLessThanOrEqual(63)
    expect(name).toMatch(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/)
    expect(archilSandboxName(`${long}x`)).not.toBe(name)
    expect(archilSandboxName(PERSON)).toBe('shuttle-user-org-1-user-1')
  })

  test('the image must be given by digest', () => {
    expect(archilImage(DIGEST)).toEqual({ kind: 'reference', reference: DIGEST })
    expect(archilImage('b'.repeat(64))).toEqual({ kind: 'built', imageId: 'b'.repeat(64) })
    expect(() => archilImage('node:24-bookworm')).toThrow('by digest')
    expect(() => archilImage(undefined)).toThrow('ARCHIL_IMAGE is not set')
  })

  test("a person's sandbox: allow-all egress with no rules, no idle pause, nothing mounted", () => {
    const request = personalSandboxRequest(env, PERSON)

    expect(request.egress).toEqual({ default: 'allow' })
    expect(personalEgress()).toEqual({ default: 'allow' })
    expect(request.egress.allow).toBeUndefined()
    expect(request.egress.deny).toBeUndefined()
    expect(request.egress.drain_on_pause).toBeUndefined()
    expect(request.idleTtlSeconds).toBe(0)
    expect(request.mounts).toEqual([])
    expect(request.env).toEqual({ CLAUDE_CONFIG_DIR: '/root/.claude', CODEX_HOME: '/root/.codex' })
    expect(request.labels).toMatchObject({ app: 'shuttle', kind: 'personal' })
  })

  test('mounts over a home or a sign-in directory are refused', () => {
    for (const path of [
      '/',
      '/root',
      '/root/.claude',
      '/root/.codex/x',
      '/root/.config',
      '/home',
      '/home/ada',
    ]) {
      expect(mountAt(path)).toThrow('where sign-ins live')
    }

    expect(mountAt('/mnt/data')).not.toThrow()
    expect(mountAt('/workspace/data')).not.toThrow()
  })

  test('the sign-in paths are known', () => {
    expect(isSignInPath('/root/.claude/.credentials.json')).toBe(true)
    expect(isSignInPath('/root/.codex/auth.json')).toBe(true)
    expect(isSignInPath('/root/.config/cursor/auth.json')).toBe(true)
    expect(isSignInPath('/workspace/repo/../../root/.claude/.credentials.json')).toBe(true)
    expect(isSignInPath('/root/./.claude//.credentials.json')).toBe(true)
    expect(isSignInPath('/root/.claude/../notes.md')).toBe(false)
    expect(isSignInPath('/workspace/repo/README.md')).toBe(false)
  })

  test('a host sandbox has no default egress: the policy is required', () => {
    const spec: ArchilSandboxSpec = {
      image: { kind: 'reference', reference: DIGEST },
      vcpuCount: 4,
      memoryMib: 8192,
      egress: { default: 'deny', allow: ['api.example.com'] },
      labels: { owner: 'host' },
      maxTtlSeconds: 3600,
      idleTtlSeconds: 600,
      onTimeout: 'delete',
    }

    // @ts-expect-error a spec without an egress policy does not type-check
    const missing: ArchilSandboxSpec = { ...spec, egress: undefined }

    expect(missing.image).toEqual(spec.image)

    const request = hostSandboxRequest(spec, 'run:abc')

    expect(request.egress).toEqual({ default: 'deny', allow: ['api.example.com'] })
    expect(request.labels).toMatchObject({ owner: 'host', app: 'shuttle', kind: 'hosted' })

    expect(() =>
      hostSandboxRequest(
        { ...spec, mounts: [{ diskId: 'dsk-0123456789abcdef', path: '/root/.claude' }] },
        'run:abc',
      ),
    ).toThrow('where sign-ins live')
  })
})

describe('client', () => {
  test('creates a sandbox once and finds it by name after', async () => {
    const fake = new FakeArchil()
    const client = fake.client()
    const request = personalSandboxRequest(env, PERSON)
    const first = await ensureArchilSandbox(client, request, 1)
    const second = await ensureArchilSandbox(client, request, 1)

    expect(second.id).toBe(first.id)
    expect(fake.sandboxes.size).toBe(1)

    const sent = fake.callsTo('/api/sandboxes').find((call) => call.method === 'POST')

    expect(JSON.parse(sent?.body ?? '{}')).toMatchObject({
      name: 'shuttle-user-org-1-user-1',
      base_image: DIGEST,
      network: { egress: { default: 'allow' } },
      idle_ttl_seconds: 0,
      mounts: [],
      ports: [],
      enable_service_ingress: false,
      env: PINNED_CONFIG_ENV,
    })
  })

  test('a name already taken returns the sandbox that has it', async () => {
    const fake = new FakeArchil()
    const client = fake.client()
    const request = personalSandboxRequest(env, PERSON)
    const first = await client.createSandbox(request)
    const again = await client.createSandbox(request)

    expect(again.id).toBe(first.id)
  })

  test('a stopped sandbox is started cold; its checkpoint is never read back', async () => {
    const fake = new FakeArchil()
    const client = fake.client()
    const request = personalSandboxRequest(env, PERSON)
    const sandbox = await ensureArchilSandbox(client, request, 1)
    const stopped = await client.stopSandbox(sandbox.id)

    expect(stopped.status).toBe('stopped')
    expect(Object.keys(stopped)).not.toContain('checkpoint')
    // Archil keeps one; Shuttle's view of the sandbox does not carry it.
    expect(fake.sandboxes.get(sandbox.id)?.checkpoint).not.toBeNull()

    const started = await ensureArchilSandbox(client, request, 1)

    expect(started.status).toBe('running')
    expect(fake.sandboxes.get(sandbox.id)?.starts).toBe(2)
    expect(forbiddenCalls(fake)).toEqual([])
  })

  test('the client has no fork, pause, resume, public port or network call', () => {
    const methods = Object.getOwnPropertyNames(ArchilClient.prototype).join(' ').toLowerCase()

    for (const word of ['fork', 'pause', 'resume', 'expose', 'network', 'checkpoint']) {
      expect(methods).not.toContain(word)
    }
  })

  test('delete stops first, deletes, and reads the sandbox back as gone', async () => {
    const fake = new FakeArchil()
    const client = fake.client()
    const request = personalSandboxRequest(env, PERSON)
    const sandbox = await ensureArchilSandbox(client, request, 1)

    await deleteArchilSandbox(client, request.name)

    expect(await client.getSandbox(sandbox.id)).toBeNull()
    expect(await client.findSandbox(request.name)).toBeNull()
    expect(fake.callsTo('/stop')).toHaveLength(1)
  })
})

describe('process protocol', () => {
  test('output streams in order while the process runs, then it exits', async () => {
    const { processes } = await running()
    const seen: string[] = []
    let exited = false

    const process = await processes.run('printf one; sleep 0.2; printf two >&2; exit 3', {
      onOutput: (chunk) => {
        seen.push(`${chunk.stream}:${decoder.decode(chunk.data)}@${String(exited)}`)
      },
    })

    const exit = await process.wait()

    exited = true

    expect(exit).toMatchObject({ status: 'completed', exitCode: 3 })
    expect(seen).toEqual(['stdout:one@false', 'stderr:two@false'])
    expect(process.cursor()).toBe(6)
  })

  test('stdin reaches the process, and end of input ends it', async () => {
    const { processes } = await running()
    const out: Uint8Array[] = []

    const process = await processes.run('cat', {
      onOutput: (chunk) => {
        out.push(chunk.data)
      },
    })

    await process.write(new TextEncoder().encode('hello '))
    await process.write(new TextEncoder().encode('there'))
    await process.closeStdin()
    await process.wait()

    expect(out.map((part) => decoder.decode(part)).join('')).toBe('hello there')
  })

  test('large output flows through the window without loss', async () => {
    const { processes } = await running()
    let total = 0

    const process = await processes.run('head -c 1500000 /dev/zero', {
      onOutput: (chunk) => {
        total += chunk.data.length
      },
    })

    await process.wait()

    expect(total).toBe(1_500_000)
  })

  test('a process can be followed again from an offset with nothing repeated', async () => {
    const { processes, fake } = await running()
    const first: string[] = []

    const process = await processes.run('printf abc', {
      onOutput: (c) => {
        first.push(decoder.decode(c.data))
      },
    })

    await process.wait()

    const again: string[] = []

    const attached = await processes.attach(process.id, {
      offset: 1,
      onOutput: (c) => {
        again.push(decoder.decode(c.data))
      },
    })

    const exit = await attached.wait()

    expect(first.join('')).toBe('abc')
    expect(again.join('')).toBe('bc')
    expect(exit.cursor).toBe(3)
    expect(decoder.decode(fake.outputOf(process.id))).toBe('abc')
  })

  test('a process that leaves a child holding its output is reported when it exits', async () => {
    const { processes } = await running()
    const process = await processes.run('sleep 2 & echo done')

    expect(await process.wait()).toMatchObject({ status: 'completed', exitCode: 0 })
  })

  test('kill ends a running process and what it started', async () => {
    const { processes } = await running()
    const process = await processes.run('sleep 30 & wait')

    await processes.kill(process.id)

    expect((await process.wait()).status).toBe('cancelled')
  })
})

describe('host', () => {
  test('exec streams output to onOutput and returns it all', async () => {
    const { host } = await hostFor(false)
    const chunks: string[] = []

    const process = await host.exec(['sh', '-c', 'printf out; printf err >&2'], {
      onOutput: (chunk) => chunks.push(`${chunk.stream}:${decoder.decode(chunk.data)}`),
    })

    const output = await process.output()

    expect(decoder.decode(output.stdout)).toBe('out')
    expect(decoder.decode(output.stderr)).toBe('err')
    expect(output.exitCode).toBe(0)
    expect(chunks.toSorted()).toEqual(['stderr:err', 'stdout:out'])
  })

  test('a command whose connection goes away is followed again, with nothing lost or repeated', async () => {
    const { fake, host } = await hostFor(false)
    const [sandboxId] = [...fake.sandboxes.keys()]
    const chunks: string[] = []
    const first = Promise.withResolvers<void>()

    const process = await host.exec(
      ['sh', '-c', 'echo one; sleep 0.3; echo two; sleep 0.3; echo three'],
      {
        onOutput: (chunk) => {
          chunks.push(decoder.decode(chunk.data))
          first.resolve()
        },
      },
    )

    // Dropped twice while the command runs, as Archil drops a connection after a quiet stretch.
    await first.promise
    fake.dropConnections(sandboxId ?? '')
    await new Promise((resolve) => setTimeout(resolve, 400))
    fake.dropConnections(sandboxId ?? '')

    const output = await process.output()

    expect(decoder.decode(output.stdout)).toBe('one\ntwo\nthree\n')
    expect(output.exitCode).toBe(0)
    expect(chunks.join('')).toBe('one\ntwo\nthree\n')
  })

  test('end of input that finds the connection gone is sent once the command is followed again', async () => {
    const { host, attaches } = await hostLosingInput(0)
    // `cat` ends only when end of input reaches it.
    const process = await host.exec(['sh', '-c', 'echo one; cat; echo two'])
    const output = await process.output()

    expect(decoder.decode(output.stdout)).toBe('one\ntwo\n')
    expect(output.exitCode).toBe(0)
    expect(attaches).toHaveLength(1)
  })

  test('input that finds the connection gone is sent once the command is followed again', async () => {
    const { host, attaches } = await hostLosingInput(0)
    const process = await host.exec(['cat'], { stdin: new Blob(['piped']).stream() })
    const output = await process.output()

    expect(decoder.decode(output.stdout)).toBe('piped')
    expect(output.exitCode).toBe(0)
    expect(attaches).toHaveLength(1)
  })

  test('a command whose input may have been lost fails instead of ending on part of it', async () => {
    const { host, attaches, fake } = await hostLosingInput(1)
    const process = await host.exec(['cat'], { stdin: new Blob(['piped']).stream() })

    expect(await failureOf(process.output())).toContain('may not have received all of its input')
    expect(attaches).toEqual([])
    expect([...fake.processes.values()].map((started) => started.stdinClosed)).toEqual([false])

    for (const started of fake.processes.values()) {
      started.kill()
    }
  })

  test('a connection lost while following a command again is followed again too', async () => {
    const { fake, processes, sandbox } = await running()
    let attaches = 0

    const host = archilHost(
      {
        run: async (command, options) => {
          const process = await processes.run(command, options)

          fake.dropConnections(sandbox.id)

          return process
        },
        attach: async (id, options) => {
          attaches += 1

          if (attaches === 1) {
            throw new ProcessConnectionLost('Archil process connection closed before exit')
          }

          return processes.attach(id, options)
        },
      },
      { personal: false },
    )

    const process = await host.exec(['sh', '-c', 'cat; echo done'])

    expect(decoder.decode((await process.output()).stdout)).toBe('done\n')
    expect(attaches).toBe(2)
  })

  test('stdin, files and directories work', async () => {
    const { host, disk } = await hostFor(false)
    const dir = join(disk, 'work/a/b')

    await host.mkdir(dir)
    await host.writeFile(join(dir, 'note.txt'), 'kept on the disk')

    expect(await host.readFile(join(dir, 'note.txt'))).toBe('kept on the disk')

    await host.writeBytes(join(dir, 'bytes'), new Uint8Array([0, 1, 2, 255]))

    expect([...(await host.readBytes(join(dir, 'bytes')))]).toEqual([0, 1, 2, 255])
    expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('kept on the disk')
    expect(await failureOf(host.readFile(join(dir, 'missing')))).toContain('ENOENT')

    const piped = await host.exec(['cat'], { stdin: new Blob(['piped']).stream() })

    expect(decoder.decode((await piped.output()).stdout)).toBe('piped')
  })

  test("a person's host never reads a sign-in, and only checks that one is there", async () => {
    const { host, disk } = await hostFor(true)

    expect(await failureOf(host.readFile('/root/.claude/.credentials.json'))).toContain(
      'does not read',
    )

    expect(await failureOf(host.readBytes('/root/.codex/auth.json'))).toContain('does not read')

    expect(await failureOf(host.readFile('/root/.config/cursor/auth.json'))).toContain(
      'does not read',
    )

    // The check Shuttle makes, in the fake's home folder.
    mkdirSync(join(disk, 'home/.claude'), { recursive: true })
    writeFileSync(join(disk, 'home/.claude/.credentials.json'), 'secret')

    const check = await host.exec(['sh', '-c', 'test -s "$HOME"/.claude/.credentials.json'])

    expect((await check.output()).exitCode).toBe(0)
  })

  test("a person's commands keep the vendors' config directories on the root disk", async () => {
    const { host } = await hostFor(true)

    const process = await host.exec(
      ['sh', '-c', 'printf "%s %s" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"'],
      {
        env: { CLAUDE_CONFIG_DIR: '/mnt/disk/.claude', CODEX_HOME: '/mnt/disk/.codex' },
      },
    )

    expect(decoder.decode((await process.output()).stdout)).toBe('/root/.claude /root/.codex')
  })
})

describe('machine', () => {
  test('one sandbox per person per organization', async () => {
    const fake = new FakeArchil()

    await (await machine(fake).host()).exec(['true'])
    await (await machine(fake).host()).exec(['true'])
    await (await machine(fake, machineStorage(), 'user:org_2:user_1').host()).exec(['true'])

    expect([...fake.sandboxes.values()].map((s) => s.name).toSorted()).toEqual([
      'shuttle-user-org-1-user-1',
      'shuttle-user-org-2-user-1',
    ])
  })

  test('stopped by its own idle timer, never paused, and started again on use', async () => {
    const fake = new FakeArchil()
    const storage = machineStorage()
    const sandboxMachine = machine(fake, storage)
    const host = await sandboxMachine.host()

    await (await host.exec(['true'])).output()

    expect(storage.at).toBeGreaterThan(Date.now() + ARCHIL_IDLE_MS - 120_000)

    // Not idle yet: looked at again later.
    await sandboxMachine.alarm()

    const [sandbox] = [...fake.sandboxes.values()]

    expect(sandbox?.status).toBe('running')

    // Idle for longer than the limit.
    const realNow = Date.now
    const later = realNow() + ARCHIL_IDLE_MS + 1000

    Date.now = () => later

    try {
      await sandboxMachine.alarm()
    } finally {
      Date.now = realNow
    }

    expect(sandbox?.status).toBe('stopped')
    expect(sandbox?.memorySnapshot).toBe(false)
    expect(fake.callsTo('/stop')).toHaveLength(1)

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    expect(sandbox?.status).toBe('running')
    expect(forbiddenCalls(fake)).toEqual([])
  })

  test('stopped when idle by an object that was put away since the sandbox was used', async () => {
    const fake = new FakeArchil()
    const storage = machineStorage()

    await (await (await machine(fake, storage).host()).exec(['true'])).output()

    const [sandbox] = [...fake.sandboxes.values()]

    // The alarm wakes a new object, which has seen no use of its own.
    await machine(fake, storage).alarm()

    expect(sandbox?.status).toBe('stopped')
    expect(fake.callsTo('/pause')).toEqual([])
  })

  test('previews go through a private port token, never a public port', async () => {
    const seen: Request[] = []

    const fake = new FakeArchil(async (_port, request) => {
      seen.push(request)

      return new Response('page')
    })

    const sandboxMachine = machine(fake)

    const response = await sandboxMachine.preview(
      new Request('https://preview.example.com/app?x=1', { headers: { cookie: 'a=b' } }),
      3000,
    )

    expect(await response.text()).toBe('page')
    expect(fake.portRequests[0]?.url).toContain('3000-')
    expect(fake.portRequests[0]?.url).toEndWith('/app?x=1')
    expect(seen[0]?.headers.get('x-archil-token')).toStartWith('port-')
    expect(forbiddenCalls(fake)).toEqual([])
  })

  test('destroy deletes the sandbox and its disk, and it reads back as gone', async () => {
    const fake = new FakeArchil()
    const storage = machineStorage()
    const sandboxMachine = machine(fake, storage)

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    const [sandbox] = [...fake.sandboxes.values()]

    expect(await sandboxMachine.destroy()).toBe(true)
    expect(sandbox?.status).toBe('deleted')
    expect(storage.at).toBeNull()
    expect(await fake.client().getSandbox(sandbox?.id ?? '')).toBeNull()
  })

  test('says whether there is one to delete, without making or starting it', async () => {
    const fake = new FakeArchil()
    const sandboxMachine = machine(fake)

    expect(await sandboxMachine.exists()).toBe(false)
    expect(fake.sandboxes.size).toBe(0)

    await (await (await sandboxMachine.host()).exec(['true'])).output()
    await sandboxMachine.stop()

    expect(await sandboxMachine.exists()).toBe(true)
    expect([...fake.sandboxes.values()][0]?.status).toBe('stopped')

    await sandboxMachine.destroy()

    expect(await sandboxMachine.exists()).toBe(false)
  })

  test('stop stops it at once and keeps its disk', async () => {
    const fake = new FakeArchil()
    const sandboxMachine = machine(fake)

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    const [sandbox] = [...fake.sandboxes.values()]

    expect(await sandboxMachine.stop()).toBe(true)
    expect(sandbox?.status).toBe('stopped')
    expect(forbiddenCalls(fake)).toEqual([])
  })

  test('is neither stopped nor deleted under a command that is running', async () => {
    const fake = new FakeArchil()
    const sandboxMachine = machine(fake)
    const command = await (await sandboxMachine.host()).exec(['sleep', '1'])
    const [sandbox] = [...fake.sandboxes.values()]

    expect(await sandboxMachine.stop()).toBe(false)
    expect(await sandboxMachine.destroy()).toBe(false)
    expect(sandbox?.status).toBe('running')

    await command.output()

    expect(await sandboxMachine.destroy()).toBe(true)
  })

  test("a person's sandbox makes its pinned config directories once, before anything runs", async () => {
    const fake = new FakeArchil()
    const sandboxMachine = machine(fake)

    await (await (await sandboxMachine.host()).exec(['true'])).output()
    await (await (await sandboxMachine.host()).exec(['echo', 'again'])).output()

    expect(fake.commands.map((entry) => entry.command)).toEqual([
      pinnedConfigDirsCommand(),
      "'true'",
      "'echo' 'again'",
    ])

    // Started again after it stopped: made again before the first command.
    for (const sandbox of fake.sandboxes.values()) {
      await fake.client().stopSandbox(sandbox.id)
    }

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    expect(fake.commands.map((entry) => entry.command).slice(3)).toEqual([
      pinnedConfigDirsCommand(),
      "'true'",
    ])
  })

  test('puts the bridge it was built with in a machine kept from an older image, once each time it runs', async () => {
    const fake = new FakeArchil()
    // Relative, so the fake writes inside its stand-in for the root disk.

    const install = {
      bridge: { digest: 'd1', files: { 'main.ts': '// new bridge', 'lsp/cli.ts': '// new cli' } },
      dir: 'opt/shuttle-bridge',
    }

    const sandboxMachine = machine(fake, machineStorage(), PERSON, env, install)

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    const [sandbox] = [...fake.sandboxes.values()]
    const dir = join(sandbox?.disk ?? '', 'opt/shuttle-bridge')

    expect(readFileSync(join(dir, 'main.ts'), 'utf8')).toBe('// new bridge')
    expect(readFileSync(join(dir, 'lsp/cli.ts'), 'utf8')).toBe('// new cli')
    // Before the command it came ahead of.
    expect(fake.commands.at(-1)?.command).toBe("'true'")

    // The image's older bridge comes back, as a machine made before the release would have it.
    writeFileSync(join(dir, 'main.ts'), '// old bridge')
    writeFileSync(join(dir, '.shuttle-bridge-digest'), 'd0')

    // Not looked at again while it runs.
    await (await (await sandboxMachine.host()).exec(['true'])).output()
    expect(readFileSync(join(dir, 'main.ts'), 'utf8')).toBe('// old bridge')

    // Found running again after a stop: put back before the first command.
    for (const each of fake.sandboxes.values()) {
      await fake.client().stopSandbox(each.id)
    }

    await (await (await sandboxMachine.host()).exec(['true'])).output()
    expect(readFileSync(join(dir, 'main.ts'), 'utf8')).toBe('// new bridge')
    expect(readFileSync(join(dir, '.shuttle-bridge-digest'), 'utf8')).toBe('d1')
  })

  test('a bridge that cannot be put in place is logged and the command still runs', async () => {
    const fake = new FakeArchil()
    const warnings: string[] = []
    const realWarn = console.warn
    // A file where the bridge's folder should be: mkdir fails.

    const install = {
      bridge: { digest: 'd1', files: { 'main.ts': '// new' } },
      dir: 'blocked/bridge',
    }

    const sandboxMachine = machine(fake, machineStorage(), PERSON, env, install)

    console.warn = (message: string) => warnings.push(message)

    try {
      // Made by `host()`; nothing has run in it yet.
      const host = await sandboxMachine.host()
      const [sandbox] = [...fake.sandboxes.values()]

      writeFileSync(join(sandbox?.disk ?? '', 'blocked'), 'a file')

      const ran = await (await host.exec(['echo', 'ran'])).output()

      expect(decoder.decode(ran.stdout)).toBe('ran\n')

      expect(warnings.some((warning) => warning.includes('could not put the agent bridge'))).toBe(
        true,
      )
    } finally {
      console.warn = realWarn
    }
  })

  test('a failure to make the pinned config directories is logged and the command still runs', async () => {
    const fake = new FakeArchil()
    const warnings: string[] = []
    const realWarn = console.warn
    let refusals = 0

    // Archil refuses the first try at making them, as a connection that drops would.
    const failing = (): ArchilClient => {
      const client = fake.client()
      const processesOf = client.processes.bind(client)

      client.processes = (id: string): SandboxProcesses => {
        const processes = processesOf(id)
        const run = processes.run.bind(processes)

        processes.run = async (command, options) => {
          if (command === pinnedConfigDirsCommand() && refusals === 0) {
            refusals += 1
            throw new Error('connection lost')
          }

          return run(command, options)
        }

        return processes
      }

      return client
    }

    console.warn = (message: string) => warnings.push(message)

    try {
      const sandboxMachine = new ArchilMachine(machineStorage(), env, PERSON, failing, null)
      const first = await (await (await sandboxMachine.host()).exec(['echo', 'ran'])).output()

      expect(decoder.decode(first.stdout)).toBe('ran\n')
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('connection lost')

      // Tried again before the next command, since it never reached the sandbox.
      await (await (await sandboxMachine.host()).exec(['true'])).output()

      expect(fake.commands.map((entry) => entry.command)).toEqual([
        "'echo' 'ran'",
        pinnedConfigDirsCommand(),
        "'true'",
      ])
    } finally {
      console.warn = realWarn
    }
  })

  test('the pinned config directories are made, owner only, and an existing one is left as it is', async () => {
    const root = mkdtempSync(join(tmpdir(), 'archil-pinned-'))
    const kept = join(root, '.claude')

    mkdirSync(kept, { mode: 0o755 })

    const dirs = [kept, join(root, '.codex'), join(root, "it's/.codex")]
    const made = Bun.spawnSync(['sh', '-c', pinnedConfigDirsCommand(dirs)])

    expect(made.exitCode).toBe(0)
    expect(statSync(kept).mode & 0o777).toBe(0o755)
    expect(statSync(join(root, '.codex')).mode & 0o777).toBe(0o700)
    expect(statSync(join(root, "it's/.codex")).mode & 0o777).toBe(0o700)
    expect(pinnedConfigDirsCommand()).toContain("'/root/.codex'")
  })

  test("a host's sandbox pins no directories, so makes none", async () => {
    const fake = new FakeArchil()

    const hosted = fakeEnv({
      ...env,
      ARCHIL_SANDBOXES: {
        sandboxFor: () => ({
          image: { kind: 'built', imageId: 'c'.repeat(64) },
          vcpuCount: 2,
          memoryMib: 2048,
          egress: { default: 'deny' },
          labels: {},
          maxTtlSeconds: 600,
          idleTtlSeconds: 300,
          onTimeout: 'delete',
        }),
      },
    })

    await (
      await (await machine(fake, machineStorage(), 'run:abc', hosted).host()).exec(['true'])
    ).output()

    expect(fake.commands.map((entry) => entry.command)).toEqual(["'true'"])
  })

  test('waking the sandbox replaces a cached look that found it asleep', async () => {
    const fake = new FakeArchil()
    const sandboxMachine = machine(fake)

    // Asked before it exists, or while it is stopped: asleep, and the answer is kept a while.
    expect(await sandboxMachine.isAwake()).toBe(false)

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    const looks = fake.calls.length

    expect(await sandboxMachine.isAwake()).toBe(true)
    // Known from the wake-up, without asking Archil again.
    expect(fake.calls.length).toBe(looks)
  })

  test("a sandbox that is not a person's needs the host's choice of machine", async () => {
    const fake = new FakeArchil()

    expect(await failureOf(machine(fake, machineStorage(), 'run:abc').host())).toContain(
      'ARCHIL_SANDBOXES',
    )

    const hosted = fakeEnv({
      ...env,
      ARCHIL_SANDBOXES: {
        sandboxFor: (name) =>
          name === 'run:abc'
            ? {
                image: { kind: 'built', imageId: 'c'.repeat(64) },
                vcpuCount: 8,
                memoryMib: 16_384,
                egress: { default: 'deny' },
                labels: { test: 'true' },
                maxTtlSeconds: 600,
                idleTtlSeconds: 300,
                onTimeout: 'delete',
              }
            : null,
      },
    })

    await (
      await (await machine(fake, machineStorage(), 'run:abc', hosted).host()).exec(['true'])
    ).output()

    const [sandbox] = [...fake.sandboxes.values()]

    expect(sandbox?.body).toMatchObject({
      image_id: 'c'.repeat(64),
      vcpu_count: 8,
      mem_size_mib: 16_384,
      network: { egress: { default: 'deny' } },
      on_timeout: 'delete',
      idle_ttl_seconds: 300,
    })

    expect(sandbox?.labels).toMatchObject({ test: 'true', kind: 'hosted' })
  })
})

describe('host-named machines', () => {
  const spec: ArchilSandboxSpec = {
    name: 'acme-session-7',
    image: { kind: 'built', imageId: 'c'.repeat(64) },
    vcpuCount: 2,
    memoryMib: 4096,
    egress: { default: 'allow' },
    labels: { kind: 'session', owner: 'host' },
    maxTtlSeconds: 3600,
    idleTtlSeconds: 0,
    onTimeout: 'pause',
    idleStopSeconds: 120,
  }

  const hosted = fakeEnv({
    ...env,
    ARCHIL_SANDBOXES: { sandboxFor: (name) => (name === 'session:abc' ? spec : null) },
  })

  test("the host's name and labels are kept; Shuttle's other labels are added", () => {
    const request = hostSandboxRequest(spec, 'session:abc')

    // Archil takes label values of letters, digits, `.`, `_` and `-`, at most 63 of them.
    expect(request.labels['shuttle.sandbox']).toBe('session-abc')
    expect(personalSandboxRequest(env, PERSON).labels['shuttle.sandbox']).toBe('user-org_1-user_1')
    expect(archilLabelValue(`session:${'x'.repeat(80)}`)).toMatch(/^[A-Za-z0-9._-]{1,63}$/)

    expect(request.name).toBe('acme-session-7')
    expect(request.labels).toMatchObject({ kind: 'session', owner: 'host', app: 'shuttle' })
    expect(hostMachineName({}, 'session:abc')).toBe(archilSandboxName('session:abc'))
    expect(() => hostMachineName({ name: 'Not A Name' }, 'session:abc')).toThrow('lower case')
    expect(() => hostMachineName({ name: 'a'.repeat(64) }, 'session:abc')).toThrow('lower case')
  })

  test("stopped after the host's idle time, found and deleted by the host's name", async () => {
    const fake = new FakeArchil()
    const storage = machineStorage()
    const sandboxMachine = machine(fake, storage, 'session:abc', hosted)

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    const [sandbox] = [...fake.sandboxes.values()]

    expect(sandbox?.name).toBe('acme-session-7')
    expect(storage.at).toBeLessThan(Date.now() + 121_000)

    const realNow = Date.now
    const later = realNow() + 121_000

    Date.now = () => later

    try {
      await sandboxMachine.alarm()
    } finally {
      Date.now = realNow
    }

    expect(sandbox?.status).toBe('stopped')

    await (await (await sandboxMachine.host()).exec(['true'])).output()

    expect(sandbox?.status).toBe('running')
    expect(await sandboxMachine.destroy()).toBe(true)
    expect(sandbox?.status).toBe('deleted')
    expect(forbiddenCalls(fake)).toEqual([])
  })

  test("with personal sandboxes off, sessions stay put and no person's sandbox is made", async () => {
    const off = fakeEnv({ ...hosted, SHUTTLE_PERSONAL_SANDBOXES: 'off' })

    expect(sandboxesArePersonal(off)).toBe(false)
    expect(sandboxesArePersonal(hosted)).toBe(true)
    expect(personalSandboxesAllowed(off)).toBe(false)

    const fake = new FakeArchil()

    expect(await failureOf(machine(fake, machineStorage(), PERSON, off).host())).toContain(
      'SHUTTLE_PERSONAL_SANDBOXES',
    )

    expect(fake.calls).toEqual([])
    expect(fake.sandboxes.size).toBe(0)
  })
})

describe('source', () => {
  const files = [
    'archil.ts',
    'archil-client.ts',
    'archil-host.ts',
    'archil-personal.ts',
    'archil-process.ts',
    'providers/archil.ts',
  ]

  const dir = join(import.meta.dir)

  test('no Archil module names a fork, pause or resume endpoint, or a sign-in file', () => {
    for (const file of files) {
      const source = readFileSync(join(dir, file), 'utf8')

      for (const forbidden of [
        "'/fork",
        '/fork`',
        '/pause`',
        '/resume`',
        '/ports/',
        '.credentials.json',
        'auth.json',
        "'collect'",
      ]) {
        expect(`${file}: ${source.includes(forbidden) ? forbidden : 'clean'}`).toBe(
          `${file}: clean`,
        )
      }
    }
  })
})
