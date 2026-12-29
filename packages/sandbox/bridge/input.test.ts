import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createInputReader, removeInput } from './main.ts'
import { BRIDGE_INPUT_FILE } from './protocol.ts'

const runDir = () => mkdtempSync(join(tmpdir(), 'shuttle-input-'))

describe('createInputReader', () => {
  test('removes the reply as soon as it is read', async () => {
    const dir = runDir()
    const reply = createInputReader(dir, new AbortController().signal)()

    writeFileSync(join(dir, BRIDGE_INPUT_FILE), 'a-code')

    expect(await reply).toBe('a-code')
    expect(existsSync(join(dir, BRIDGE_INPUT_FILE))).toBe(false)
  })
})

describe('removeInput', () => {
  test('removes a reply nobody read, whole or half written', () => {
    const dir = runDir()
    const files = [BRIDGE_INPUT_FILE, `${BRIDGE_INPUT_FILE}.tmp`].map((name) => join(dir, name))

    for (const file of files) {
      writeFileSync(file, 'a-code')
    }

    removeInput(dir)

    expect(files.filter((file) => existsSync(file))).toEqual([])
  })

  test('is fine with nothing to remove', () => {
    expect(() => removeInput(runDir())).not.toThrow()
  })
})
