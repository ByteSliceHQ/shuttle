import { afterAll, describe, expect, test } from 'bun:test'

import { deleteArchilSandbox, ensureArchilSandbox } from './archil'
import { ArchilClient, type ArchilCreateRequest } from './archil-client'
import { archilHost } from './archil-host'
import {
  deletePersonalSandboxes,
  findPersonalSandbox,
  personalSandboxLabels,
} from './archil-personal'
import { ArchilMachine } from './providers/archil'
import { fakeEnv } from './testing/fake-env'
import { machineStorage } from './testing/machine-storage'

/**
 * Against Archil itself. Runs only when `ARCHIL_API_KEY` is set (and `ARCHIL_REGION`, default
 * `aws-us-east-1`). Every sandbox it makes is deleted at the end, even when a test fails. The first
 * test's is labelled `shuttle-test: true` and denied all egress; `ARCHIL_TEST_IMAGE` names its
 * image, by default Archil's own `node:24-bookworm`. The second makes sandboxes for a person that
 * does not exist, with a new name each time.
 */

const apiKey = Bun.env.ARCHIL_API_KEY?.trim() ?? ''
const live = apiKey !== ''
const name = `shuttle-test-${crypto.randomUUID().slice(0, 8)}`
const decoder = new TextDecoder()

const client = live
  ? new ArchilClient({ apiKey, region: Bun.env.ARCHIL_REGION?.trim() ?? 'aws-us-east-1' })
  : null

const request: ArchilCreateRequest = {
  name,
  image: { kind: 'reference', reference: Bun.env.ARCHIL_TEST_IMAGE?.trim() ?? 'node:24-bookworm' },
  vcpuCount: 1,
  memoryMib: 2048,
  env: {},
  egress: { default: 'deny' },
  mounts: [],
  labels: { 'shuttle-test': 'true', app: 'shuttle' },
  maxTtlSeconds: 1800,
  idleTtlSeconds: 600,
  onTimeout: 'delete',
}

/** Two public images that differ in what they have installed. */
const NODE_22 =
  'docker.io/library/node:22-bookworm-slim@sha256:3f85f6ebae3420802287ac84c5d8f12390b5b594d1348c23940151ea59a2e3e6'

const NODE_24 =
  'docker.io/library/node:24-bookworm-slim@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0'

/** What a script prints in the machine. */
async function say(machine: ArchilMachine, script: string): Promise<string> {
  const output = await (await (await machine.host()).exec(['bash', '-c', script])).output()

  return decoder.decode(output.stdout).trim()
}

const title = live ? 'Archil, for real' : 'Archil, for real (skipped: ARCHIL_API_KEY is not set)'

describe.skipIf(!live)(title, () => {
  afterAll(async () => {
    if (client !== null) {
      await deleteArchilSandbox(client, name)
    }
  })

  test(
    'create, stream a command, keep a file across a stop, delete and read back as gone',
    async () => {
      if (client === null) {
        return
      }

      const created = await ensureArchilSandbox(client, request)

      expect(created.status).toBe('running')
      expect(created.labels['shuttle-test']).toBe('true')

      const host = archilHost(client.processes(created.id), { personal: false })
      const chunks: string[] = []

      const process = await host.exec(['sh', '-c', 'echo one; sleep 1; echo two'], {
        onOutput: (chunk) => chunks.push(decoder.decode(chunk.data)),
      })

      const output = await process.output()

      expect(output.exitCode).toBe(0)
      expect(chunks.join('')).toBe('one\ntwo\n')

      await host.writeFile('/root/kept.txt', 'still here')
      await client.stopSandbox(created.id)

      const started = await ensureArchilSandbox(client, request)

      expect(started.id).toBe(created.id)

      const again = archilHost(client.processes(started.id), { personal: false })

      expect(await again.readFile('/root/kept.txt')).toBe('still here')

      await deleteArchilSandbox(client, name)

      const gone = await client.getSandbox(created.id)

      expect(gone === null || gone.status === 'deleted' || gone.status === 'deleting').toBe(true)
    },
    { timeout: 600_000 },
  )

  test(
    "a person's sandbox is replaced from a new image with its files, directly from one to the other",
    async () => {
      if (client === null) {
        return
      }

      const person = `user:org_live:${crypto.randomUUID()}`

      const machine = (image: string) =>
        new ArchilMachine(
          machineStorage(),
          fakeEnv({ SHUTTLE_WORKSPACE_MODE: 'archil', ARCHIL_IMAGE: image, ARCHIL_VCPUS: '1' }),
          person,
          () => client,
        )

      try {
        const before = machine(NODE_22)

        expect(await say(before, 'node --version')).toStartWith('v22.')

        const digest = await say(
          before,
          [
            'umask 077',
            'echo signed-in > /root/.codex/state',
            'mkdir -p /workspace/worktrees/run_1',
            'head -c 50000000 /dev/urandom > /workspace/worktrees/run_1/work',
            'sha256sum < /workspace/worktrees/run_1/work',
          ].join('; '),
        )

        const old = await findPersonalSandbox(client, person)

        await client.stopSandbox(old?.id ?? '')

        const after = machine(NODE_24)

        expect(await say(after, 'node --version')).toStartWith('v24.')
        expect(await say(after, 'sha256sum < /workspace/worktrees/run_1/work')).toBe(digest)

        expect(await say(after, 'stat -c %a /root/.codex/state; cat /root/.codex/state')).toBe(
          '600\nsigned-in',
        )

        const left = await client.listSandboxes(personalSandboxLabels(person))

        expect(left.map((sandbox) => sandbox.id)).not.toContain(old?.id)
        expect(left).toHaveLength(1)
      } finally {
        await deletePersonalSandboxes(client, person)
      }

      expect(await client.listSandboxes(personalSandboxLabels(person))).toEqual([])
    },
    { timeout: 600_000 },
  )
})
