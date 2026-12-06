import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '../../../..')
let dir = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'composite-widgets-'))

  writeFileSync(
    join(dir, '.oxlintrc.json'),
    JSON.stringify({
      jsPlugins: [{ name: 'anti-slop', specifier: join(root, 'tools/oxlint/anti-slop/index.ts') }],
      categories: { correctness: 'off' },
      rules: { 'anti-slop/no-hand-built-composite-widgets': 'error' },
    }),
  )
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** The roles the rule reports in a component whose only element is `<div ${attribute} />`. */
function reported(name: string, attribute: string): string[] {
  const file = join(dir, `${name}.tsx`)

  writeFileSync(
    file,
    `const ROLE = 'tab'\nexport const Part = (props: { on: boolean; role?: string }) => <div ${attribute} />\nexport { ROLE }\n`,
  )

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
    .filter((entry) => entry.code === 'anti-slop(no-hand-built-composite-widgets)')
    .map((entry) => /role="([a-z]+)"/.exec(entry.message)?.[1] ?? '')
}

describe('no-hand-built-composite-widgets', () => {
  test('reports a composite role written as a string', () => {
    expect(reported('string', 'role="radio"')).toEqual(['radio'])
    expect(reported('braces', "role={'menuitemradio'}")).toEqual(['menuitemradio'])
    expect(reported('template', 'role={`tree`}')).toEqual(['tree'])
  })

  test('reports one on either side of a condition', () => {
    expect(reported('then', "role={props.on ? 'tab' : undefined}")).toEqual(['tab'])
    expect(reported('else', "role={props.on ? undefined : 'tablist'}")).toEqual(['tablist'])
    expect(reported('and', "role={props.on && 'menu'}")).toEqual(['menu'])
    expect(reported('or', "role={props.role ?? 'treeitem'}")).toEqual(['treeitem'])
  })

  test('leaves roles with no keyboard pattern of their own alone', () => {
    expect(reported('alert', 'role="alert"')).toEqual([])
    expect(reported('status', "role={props.on ? 'alert' : 'status'}")).toEqual([])
    expect(reported('checkbox', 'role="checkbox"')).toEqual([])
    expect(reported('none', 'className="tab"')).toEqual([])
  })

  test('does not follow a role that comes from a name or a spread', () => {
    expect(reported('name', 'role={ROLE}')).toEqual([])
    expect(reported('prop', 'role={props.role}')).toEqual([])
    expect(reported('spread', "{...{ role: 'tab' }}")).toEqual([])
  })
})
