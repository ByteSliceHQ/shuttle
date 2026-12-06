import { describe, expect, test } from 'bun:test'

import { daytonaHost } from './daytona-host'
import type { HostChunk } from './host'

const decoder = new TextDecoder()

describe('onOutput on a host that cannot stream', () => {
  test('Daytona hands the whole output over once per stream when the command ends', async () => {
    const host = daytonaHost({
      process: {
        // What the wrapper prints: stdout, a marker line, then stderr.
        executeCommand: async (command) => {
          const marker = /__shuttle_[0-9a-f-]+__/.exec(command)?.[0] ?? ''

          return { exitCode: 0, result: `out\n${marker}\nerr` }
        },
      },
      fs: { uploadFile: async () => {}, downloadFile: async () => new Uint8Array() },
    })

    const chunks: HostChunk[] = []
    const process = await host.exec(['true'], { onOutput: (chunk) => chunks.push(chunk) })
    const output = await process.output()

    expect(decoder.decode(output.stdout)).toBe('out')

    expect(chunks.map((chunk) => `${chunk.stream}:${decoder.decode(chunk.data)}`)).toEqual([
      'stdout:out',
      'stderr:err',
    ])
  })
})
