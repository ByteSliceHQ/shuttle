import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '../../../..')
let dir = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'reducer-return-type-'))

  writeFileSync(
    join(dir, '.oxlintrc.json'),
    JSON.stringify({
      jsPlugins: [{ name: 'anti-slop', specifier: join(root, 'tools/oxlint/anti-slop/index.ts') }],
      categories: { correctness: 'off' },
      rules: { 'anti-slop/require-reducer-return-type': 'error' },
    }),
  )
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** The messages the rule reports for a file holding `source`. */
function reported(name: string, source: string): string[] {
  const file = join(dir, `${name}.ts`)

  writeFileSync(file, source)

  const run = Bun.spawnSync(
    [
      join(root, 'node_modules/.bin/oxlint'),
      '--config',
      join(dir, '.oxlintrc.json'),
      '-f',
      'json',
      file,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  )

  const output = JSON.parse(run.stdout.toString()) as {
    diagnostics: { code: string; message: string }[]
  }

  return output.diagnostics
    .filter((diagnostic) => diagnostic.code.includes('require-reducer-return-type'))
    .map((diagnostic) => diagnostic.message)
}

describe('require-reducer-return-type', () => {
  test('reports a step, reduce or initialState with no written return type', () => {
    const messages = reported(
      'unwritten',
      [
        'interface State { readonly n: number }',
        'export const a = { initialState: (ctx: unknown) => ({ n: 0 }), step(state: State) { return state } }',
        'export const b = { reduce: (state: State) => state }',
      ].join('\n'),
    )

    expect(messages).toHaveLength(3)
    expect(messages[0]).toContain('`initialState`')
    expect(messages[1]).toContain('`step`')
    expect(messages[2]).toContain('`reduce`')
  })

  test('accepts written return types, plain values and other members', () => {
    const messages = reported(
      'written',
      [
        'interface State { readonly n: number }',
        'const reduceState = (state: State): State => state',
        'export const a = { initialState: (): State => ({ n: 0 }), step(state: State): State { return state } }',
        'export const b = { initialState: { n: 0 }, reduce: reduceState }',
        'export const c = { effects: (state: State) => [state], other() { return 1 } }',
      ].join('\n'),
    )

    expect(messages).toEqual([])
  })
})
