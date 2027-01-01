import { describe, expect, test } from 'bun:test'

import { ContainerWorkspace, withoutBinary } from './container-workspace'
import type { SandboxHost } from './host'
import { fakeEnv } from './testing/fake-env'

const binary = (length: number) =>
  Array.from({ length }, (_, at) => String.fromCharCode(at % 7 === 6 ? 10 : at % 9)).join('')

describe('what a command prints', () => {
  test('is the text it printed, as it was', () => {
    for (const text of [
      '',
      'one\ntwo\n',
      '\u001B[31mred\u001B[0m\tand\r\n',
      'naïve 日本語 🦷\n',
      // `find -print0` separates its names with one of these each.
      './src/index.ts\0./src/routes/index.tsx\0',
    ]) {
      expect(withoutBinary(text)).toBe(text)
    }
  })

  test('names binary data and keeps the text before and after it', () => {
    const program = `${binary(900)}\n.rodata\n.text\n${binary(900)}`
    const shown = withoutBinary(`/usr/local/bin/tool\n${program}\n---\ndone\n`)

    expect(shown).toMatch(
      /^\/usr\/local\/bin\/tool\n\[binary data, not shown: \d+ characters\]\n---\ndone\n$/,
    )
  })

  test('is exact for a command that is given its own cap', async () => {
    const printed = new TextEncoder().encode(`name\n${binary(900)}`)

    const host: SandboxHost = {
      exec: async () => ({
        output: async () => ({
          stdout: new Uint8Array(printed).buffer,
          stderr: new ArrayBuffer(0),
          exitCode: 0,
        }),
      }),
      readFile: async () => '',
      writeFile: async () => undefined,
      readBytes: async () => new Uint8Array(),
      writeBytes: async () => undefined,
      mkdir: async () => undefined,
    }

    const workspace = new ContainerWorkspace(async () => host, fakeEnv())
    const agents = await workspace.exec('head -40 tool')
    const own = await workspace.exec('head -40 tool', { maxOutputBytes: 4096 })

    expect(agents.stdout).toMatch(/^name\n\[binary data, not shown: \d+ characters\]$/)
    expect(own.stdout).toBe(new TextDecoder().decode(printed))
  })
})
