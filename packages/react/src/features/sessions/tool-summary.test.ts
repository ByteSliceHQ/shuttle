import { describe, expect, test } from 'bun:test'

import type { ToolCallItem } from './session-feed'
import { runningSummary, toolSummary, toolsDuration } from './tool-summary'

let next = 0

function call(name: string, args: Record<string, string> = {}, times?: [number, number?]) {
  next += 1

  const item: ToolCallItem = {
    toolCallId: `call_${next}`,
    name,
    args,
    seq: next,
    status: times !== undefined && times[1] === undefined ? 'running' : 'ok',
    startedAt: times?.[0],
    finishedAt: times?.[1],
  }

  return item
}

describe('toolSummary', () => {
  test('says what a burst did, in the order the agent first did each', () => {
    expect(
      toolSummary([
        call('grep', { pattern: 'signup' }),
        call('read_file', { path: 'src/a.ts' }),
        call('read_file', { path: 'src/b.ts' }),
        call('edit_file', { path: 'src/a.ts' }),
        call('bash', { command: 'bun test' }),
        call('bash', { command: 'bun run lint' }),
      ]),
    ).toBe('searched once, read 2 files, edited 1 file, ran 2 commands')
  })

  test('counts a file once however often it was read or edited', () => {
    expect(
      toolSummary([
        call('edit_file', { path: 'src/a.ts' }),
        call('edit_file', { path: 'src/a.ts' }),
        call('write_file', { path: 'src/b.ts' }),
      ]),
    ).toBe('edited 2 files')
  })

  test('knows the vendor agents’ tools by their own names and fields', () => {
    expect(
      toolSummary([
        call('Read', { file_path: '/repo/a.ts' }),
        call('Edit', { file_path: '/repo/a.ts' }),
        call('Bash', { command: 'ls' }),
      ]),
    ).toBe('read 1 file, edited 1 file, ran 1 command')
  })

  test('counts tools it does not know, as it did before, when they are all there is', () => {
    expect(toolSummary([call('share_file'), call('delegate')])).toBe('used 2 tools')
    expect(toolSummary([call('share_file')])).toBe('used 1 tool')
  })

  test('counts tools it does not know apart from the ones it does', () => {
    expect(toolSummary([call('read_file', { path: 'a' }), call('share_file')])).toBe(
      'read 1 file, used 1 other tool',
    )
  })
})

describe('runningSummary', () => {
  test('says what the call under way is doing', () => {
    expect(runningSummary(call('read_file'))).toBe('reading…')
    expect(runningSummary(call('edit_file'))).toBe('editing…')
    expect(runningSummary(call('bash'))).toBe('running…')
    expect(runningSummary(call('grep'))).toBe('searching…')
    expect(runningSummary(call('share_file'))).toBe('running share_file…')
  })
})

describe('toolsDuration', () => {
  test('runs from the first call starting to the last one ending', () => {
    expect(
      toolsDuration([call('bash', {}, [1_000, 4_000]), call('bash', {}, [2_000, 9_500])]),
    ).toBe(8_500)
  })

  test('is not known while a call is under way, or for calls with no times', () => {
    expect(toolsDuration([call('bash', {}, [1_000, 4_000]), call('bash', {}, [2_000])])).toBe(
      undefined,
    )

    expect(toolsDuration([call('bash')])).toBe(undefined)
    expect(toolsDuration([])).toBe(undefined)
  })
})
