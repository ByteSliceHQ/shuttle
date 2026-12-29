import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'

import { agentBridge } from './agent-bridge.gen'
import {
  archilImage,
  archilReplacementName,
  archilSandboxName,
  IMAGE_LABEL,
  imageLabel,
  personalSandboxRequest,
} from './archil'
import { currentPersonalSandbox, REPLACES_LABEL, type CarryRoute } from './archil-personal'
import { ARCHIL_IDLE_MS, ArchilMachine } from './providers/archil'
import { FakeArchil } from './testing/archil-fake'
import { fakeEnv } from './testing/fake-env'
import { machineStorage } from './testing/machine-storage'

const PERSON = 'user:org_1:user_1'
const reference = (digit: string) => `registry.example.com/sandbox@sha256:${digit.repeat(64)}`

const envWith = (image: string) =>
  fakeEnv({
    SHUTTLE_WORKSPACE_MODE: 'archil',
    ARCHIL_API_KEY: 'archil-test-key',
    ARCHIL_REGION: 'aws-us-east-1',
    ARCHIL_IMAGE: image,
  })

const OLD = envWith(reference('a'))
const NEW = envWith(reference('b'))

/** Both fake sandboxes are on this machine, so they meet on a free port of its own. */
async function localRoute(): Promise<CarryRoute> {
  const server = createServer()

  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve))

  // SAFETY: a server listening on a TCP port has an address of this kind.
  const { port } = server.address() as AddressInfo

  await new Promise((resolve) => server.close(resolve))

  return {
    root: '.',
    port,
    url: () => `http://127.0.0.1:${String(port)}/`,
    timeoutMs: 20_000,
  }
}

/** The bridge itself, in the fake's stand-in for the root disk. */
const BRIDGE = { bridge: agentBridge, dir: 'opt/shuttle-bridge' }

/** A bridge that fails when asked to carry anything. */
const BROKEN = {
  bridge: { digest: 'broken', files: { 'main.ts': 'process.exit(1)' } },
  dir: 'opt/shuttle-bridge',
}

const open = async (fake: FakeArchil, env = NEW, kept = machineStorage(), bridge = BRIDGE) =>
  new ArchilMachine(kept, env, PERSON, () => fake.client(), bridge, await localRoute())

async function say(machine: ArchilMachine, ...argv: string[]): Promise<string> {
  const output = await (await (await machine.host()).exec(argv)).output()

  return new TextDecoder().decode(output.stdout)
}

const live = (fake: FakeArchil) =>
  [...fake.sandboxes.values()].filter((sandbox) => sandbox.status !== 'deleted')

/** The one sandbox there is. */
function only(fake: FakeArchil) {
  const [sandbox, ...others] = live(fake)

  if (sandbox === undefined || others.length > 0) {
    throw new Error(`expected one sandbox, there are ${String(live(fake).length)}`)
  }

  return sandbox
}

function put(disk: string, path: string, text: string): void {
  mkdirSync(dirname(join(disk, path)), { recursive: true })
  writeFileSync(join(disk, path), text)
}

/** A person's sandbox made from the old image, signed in and with work in it, left `status`. */
async function person(status: 'stopped' | 'running' | 'paused' | 'exited' = 'stopped') {
  const fake = new FakeArchil()

  await say(await open(fake, OLD), 'true')

  const old = only(fake)

  put(old.disk, 'root/.codex/auth.json', 'signed in')
  put(old.disk, 'workspace/worktrees/run_1/app.ts', 'unsaved work')
  old.status = status

  return { fake, old }
}

const read = (disk: string, path: string) => readFileSync(join(disk, path), 'utf8')

describe('which image a sandbox was made from', () => {
  test('is a label that fits Archil and differs with the image', () => {
    const labels = [
      imageLabel(archilImage(reference('a'))),
      imageLabel(archilImage(reference('b'))),
      imageLabel(archilImage('a'.repeat(64))),
    ]

    expect(new Set(labels).size).toBe(3)

    for (const label of labels) {
      expect(label).toMatch(/^[A-Za-z0-9._-]{1,63}$/)
    }

    // The same content under another name is the same image.
    expect(imageLabel(archilImage(`elsewhere.example.com/x@sha256:${'a'.repeat(64)}`))).toBe(
      labels[0] ?? '',
    )
  })

  test('is in the name of a replacement, which fits however long the person’s name is', () => {
    const image = archilImage(reference('b'))
    const long = `user:${'o'.repeat(40)}:${'u'.repeat(40)}`

    expect(archilReplacementName(PERSON, image)).toBe('shuttle-user-org-1-user-1-bbbbbbbbbbbb')

    for (const name of [PERSON, long]) {
      expect(archilReplacementName(name, image)).toMatch(/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/)
      expect(archilReplacementName(name, image)).not.toBe(archilSandboxName(name))
    }

    expect(archilReplacementName(long, image)).not.toBe(archilReplacementName(`${long}x`, image))
  })
})

describe("a person's sandbox made from an earlier image", () => {
  test('found stopped, is replaced with everything in it, and the old one deleted', async () => {
    const { fake, old } = await person()
    const machine = await open(fake)

    expect(await say(machine, 'cat', 'workspace/worktrees/run_1/app.ts')).toBe('unsaved work')

    const now = only(fake)

    expect(now.id).not.toBe(old.id)
    expect(old.status).toBe('deleted')
    expect(now.body.base_image).toBe(reference('b'))
    expect(now.labels[IMAGE_LABEL]).toBe(imageLabel(archilImage(reference('b'))))
    expect(read(now.disk, 'root/.codex/auth.json')).toBe('signed in')

    // It is the person's from now on, and is not replaced again.
    now.status = 'stopped'
    expect(await say(await open(fake), 'cat', 'root/.codex/auth.json')).toBe('signed in')
    expect(only(fake).id).toBe(now.id)
  })

  test('made before images were recorded, is replaced too', async () => {
    const { fake, old } = await person()

    delete old.labels[IMAGE_LABEL]
    await say(await open(fake), 'true')

    expect(only(fake).id).not.toBe(old.id)
    expect(read(only(fake).disk, 'root/.codex/auth.json')).toBe('signed in')
  })

  test('is replaced again by each later image, and by an earlier one after a rollback', async () => {
    const { fake } = await person()

    for (const digit of ['b', 'c', 'a', 'b']) {
      await say(await open(fake, envWith(reference(digit))), 'true')
      expect(only(fake).body.base_image).toBe(reference(digit))
      expect(read(only(fake).disk, 'root/.codex/auth.json')).toBe('signed in')
      only(fake).status = 'stopped'
    }
  })

  test('found running, may have a session working in it, so it is kept', async () => {
    const { fake, old } = await person('running')

    await say(await open(fake), 'true')

    expect(only(fake).id).toBe(old.id)
    expect(old.status).toBe('running')
  })

  test.each(['paused', 'exited'] as const)(
    'found %s, has nothing running that a start would keep, so it is replaced',
    async (status) => {
      const { fake, old } = await person(status)

      expect(await say(await open(fake), 'cat', 'root/.codex/auth.json')).toBe('signed in')
      expect(only(fake).id).not.toBe(old.id)
      expect(fake.callsTo('/resume')).toEqual([])
    },
  )

  test('is not replaced while it runs, and is once it has stopped for being idle', async () => {
    const { fake, old } = await person('running')
    const machine = await open(fake)

    await say(machine, 'true')

    const realNow = Date.now
    const later = realNow() + ARCHIL_IDLE_MS + 1000

    Date.now = () => later

    try {
      await machine.alarm()
    } finally {
      Date.now = realNow
    }

    expect(only(fake).id).toBe(old.id)
    expect(old.status).toBe('stopped')

    // The same object: nothing it knew of the old sandbox is used on the new one.
    expect(await say(machine, 'cat', 'root/.codex/auth.json')).toBe('signed in')
    expect(only(fake).id).not.toBe(old.id)
  })

  test('no file and no sign-in passes through Shuttle, and the token is in no command', async () => {
    const { fake } = await person()

    await say(await open(fake), 'true')

    const printed = [...fake.processes.values()]
      .flatMap((process) => process.log.map((entry) => new TextDecoder().decode(entry.data)))
      .join('\n')

    expect(printed).not.toContain('signed in')
    expect(printed).not.toContain('unsaved work')
    expect(fake.commands.some((entry) => entry.command.includes('port-'))).toBe(false)
    expect(fake.callsTo('/fork')).toEqual([])
  })
})

describe('a replacement that fails', () => {
  test('leaves the person the sandbox they had, and is not tried again for a day', async () => {
    const { fake, old } = await person()
    const kept = machineStorage()

    expect(await say(await open(fake, NEW, kept, BROKEN), 'cat', 'root/.codex/auth.json')).toBe(
      'signed in',
    )

    expect(only(fake).id).toBe(old.id)
    expect(fake.sandboxes.size).toBe(2)

    old.status = 'stopped'
    await say(await open(fake, NEW, kept), 'true')
    expect(only(fake).id).toBe(old.id)

    // Another image is worth trying at once.
    old.status = 'stopped'
    await say(await open(fake, envWith(reference('c')), kept), 'true')
    expect(only(fake).id).not.toBe(old.id)
  })

  test('cut short before the old one was deleted, is thrown away and done again', async () => {
    const { fake, old } = await person()

    const half = await fake.client().createSandbox({
      ...personalSandboxRequest(NEW, PERSON),
      name: archilReplacementName(PERSON, archilImage(reference('b'))),
      labels: { ...personalSandboxRequest(NEW, PERSON).labels, [REPLACES_LABEL]: old.id },
    })

    put(fake.sandboxes.get(half.id)?.disk ?? '', 'workspace/half', 'half')

    // Looking never takes it for the person's: theirs is stopped.
    expect(await (await open(fake)).isAwake()).toBe(false)

    await say(await open(fake), 'true')

    const now = only(fake)

    expect([old.id, half.id]).not.toContain(now.id)
    expect(existsSync(join(now.disk, 'workspace/half'))).toBe(false)
    expect(read(now.disk, 'root/.codex/auth.json')).toBe('signed in')
  })

  test('with the old one not deleted, keeps the old one and drops the new', async () => {
    const { fake, old } = await person()
    const client = fake.client()

    client.deleteSandbox = async (id) => {
      if (id === old.id) {
        throw new Error('no answer')
      }

      await fake.client().deleteSandbox(id)
    }

    const machine = new ArchilMachine(
      machineStorage(),
      NEW,
      PERSON,
      () => client,
      BRIDGE,
      await localRoute(),
    )

    expect(await say(machine, 'cat', 'root/.codex/auth.json')).toBe('signed in')
    expect(only(fake).id).toBe(old.id)
    expect(old.status).toBe('running')
  })

  test('with the old one deleted but the answer lost, goes on with the new one', async () => {
    const { fake, old } = await person()
    const client = fake.client()

    client.deleteSandbox = async (id) => {
      await fake.client().deleteSandbox(id)

      throw new Error('no answer')
    }

    const machine = new ArchilMachine(
      machineStorage(),
      NEW,
      PERSON,
      () => client,
      BRIDGE,
      await localRoute(),
    )

    expect(await say(machine, 'cat', 'root/.codex/auth.json')).toBe('signed in')
    expect(only(fake).id).not.toBe(old.id)
  })

  test('disconnecting deletes an unfinished one with the sandbox it was to replace', async () => {
    const { fake, old } = await person()
    const request = personalSandboxRequest(NEW, PERSON)

    await fake.client().createSandbox({
      ...request,
      name: `${request.name}-next`,
      labels: { ...request.labels, [REPLACES_LABEL]: old.id },
    })

    expect(await (await open(fake)).destroy()).toBe(true)
    expect(live(fake)).toEqual([])
  })
})

const listed = (id: string, status: string, labels: Record<string, string> = {}) => ({
  id,
  status,
  labels,
})

describe('telling which sandbox is the person’s', () => {
  test('the old one until it is gone, then the one that replaced it', () => {
    const next = listed('2', 'running', { [REPLACES_LABEL]: '1' })

    expect(currentPersonalSandbox([next, listed('1', 'stopped')])?.id).toBe('1')
    expect(currentPersonalSandbox([next, listed('1', 'deleting')])?.id).toBe('2')
    expect(currentPersonalSandbox([next])?.id).toBe('2')
    expect(currentPersonalSandbox([listed('1', 'deleted')])).toBeNull()
  })
})
