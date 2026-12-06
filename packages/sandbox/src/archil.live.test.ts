import { afterAll, describe, expect, test } from 'bun:test'

import { deleteArchilSandbox, ensureArchilSandbox } from './archil'
import { ArchilClient, type ArchilCreateRequest } from './archil-client'
import { archilHost } from './archil-host'

/**
 * Against Archil itself. Runs only when `ARCHIL_API_KEY` is set (and `ARCHIL_REGION`, default
 * `aws-us-east-1`). Every sandbox it makes is labelled `shuttle-test: true`, is denied all egress,
 * and is deleted at the end, even when a test fails. `ARCHIL_TEST_IMAGE` names the image, by
 * default Archil's own `node:24-bookworm`.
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
})
