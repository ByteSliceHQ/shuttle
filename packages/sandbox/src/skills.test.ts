import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { ContainerWorkspace } from './container-workspace'
import type { SandboxHost } from './host'
import { isPlaceRoot, placeFiles } from './place-files'
import {
  defineSkill,
  defineSkillBundle,
  filesDigest,
  resolveSkills,
  skillBundles,
  skillFrontMatter,
  SkillInvalid,
  skillsInstructions,
  skillsRoot,
} from './skills'
import { readSkillBundle } from './skills-directory'
import { packTar, parseTar, tarPathFits } from './tar'
import { fakeEnv } from './testing/fake-env'

const RUN = 'run1'

const STYLE = [
  '---',
  'name: house-style',
  'description: >',
  '  How this team writes TypeScript.',
  '  Use for any TypeScript change.',
  '---',
  '',
  '# House style',
].join('\n')

const roots: string[] = []

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'shuttle-skills-'))

  roots.push(root)

  return root
}

describe('a SKILL.md', () => {
  test('gives its name and description from its front matter', () => {
    expect(skillFrontMatter(STYLE)).toEqual({
      name: 'house-style',
      description: 'How this team writes TypeScript. Use for any TypeScript change.',
    })

    expect(skillFrontMatter('---\ndescription: "Quoted: with a colon"\n---\n').description).toBe(
      'Quoted: with a colon',
    )

    expect(skillFrontMatter('# No front matter')).toEqual({})
  })

  test('makes a skill, named by its folder when one is given', () => {
    const skill = defineSkill({ 'SKILL.md': STYLE, 'references/naming.md': 'Names.' }, 'style')

    expect(skill.name).toBe('style')

    expect(skill.description).toBe(
      'How this team writes TypeScript. Use for any TypeScript change.',
    )

    expect(skill.files.map((file) => file.path)).toEqual(['SKILL.md', 'references/naming.md'])
    expect(defineSkill({ 'SKILL.md': STYLE }).name).toBe('house-style')
  })

  test('is refused with no description, no SKILL.md, or a path that leaves its folder', () => {
    expect(() => defineSkill({ 'README.md': 'x' }, 'style')).toThrow(SkillInvalid)
    expect(() => defineSkill({ 'SKILL.md': '# Nothing' }, 'style')).toThrow(SkillInvalid)

    expect(() => defineSkill({ 'SKILL.md': STYLE, '../escape.md': 'x' }, 'style')).toThrow(
      SkillInvalid,
    )

    expect(() => defineSkill({ 'SKILL.md': STYLE }, 'Not A Name')).toThrow(SkillInvalid)
  })
})

const lines = (text: string) => text.split('\n').filter((line) => line.startsWith('- '))

describe("a session's bundles", () => {
  const house = defineSkillBundle('house', {
    style: { 'SKILL.md': STYLE, 'references/naming.md': 'Names.' },
  })

  const other = defineSkillBundle('other', {
    style: { 'SKILL.md': STYLE },
    testing: { 'SKILL.md': '---\ndescription: How to test.\n---\n' },
  })

  test('are each laid out as a plugin under the session folder, their skills named by bundle', () => {
    const resolved = resolveSkills(RUN, [house, other])
    const root = skillsRoot(RUN)

    expect(resolved.skills).toEqual([
      {
        name: 'house:style',
        description: 'How this team writes TypeScript. Use for any TypeScript change.',
        bundle: 'house',
        path: `${root}/house/skills/style`,
      },
      {
        name: 'other:style',
        description: 'How this team writes TypeScript. Use for any TypeScript change.',
        bundle: 'other',
        path: `${root}/other/skills/style`,
      },
      {
        name: 'other:testing',
        description: 'How to test.',
        bundle: 'other',
        path: `${root}/other/skills/testing`,
      },
    ])

    expect(resolved.bundles).toEqual([
      { name: 'house', path: `${root}/house` },
      { name: 'other', path: `${root}/other` },
    ])

    expect(resolved.files.map((file) => file.path)).toEqual([
      'house/skills/style/SKILL.md',
      'house/skills/style/references/naming.md',
      'other/skills/style/SKILL.md',
      'other/skills/testing/SKILL.md',
      'house/.claude-plugin/plugin.json',
      'other/.claude-plugin/plugin.json',
      'INDEX.md',
    ])

    expect(resolved.skipped).toEqual([])
    expect(skillBundles(RUN, resolved.skills)).toEqual(resolved.bundles)
  })

  test('keep the first of two skills of one name that a bundle is given twice', () => {
    const resolved = resolveSkills(RUN, [house, house])

    expect(resolved.skills.map((skill) => skill.name)).toEqual(['house:style'])
    expect(resolved.skipped).toEqual(['house:style: the bundle already has a skill of this name'])
  })

  test('leave out a skill that could not be written, and say so', () => {
    const resolved = resolveSkills(RUN, [
      {
        name: 'bad',
        skills: [
          { name: '../up', description: 'x', files: [{ path: 'SKILL.md', content: 'x' }] },
          { name: 'no-manifest', description: 'x', files: [{ path: 'notes.md', content: 'x' }] },
          {
            name: 'escapes',
            description: 'x',
            files: [
              { path: 'SKILL.md', content: 'x' },
              { path: '../../x', content: 'x' },
            ],
          },
        ],
      },
    ])

    expect(resolved.skills).toEqual([])
    expect(resolved.files).toEqual([])
    expect(resolved.skipped).toHaveLength(3)

    expect(resolveSkills(RUN, [{ ...house, name: 'Not A Name' }])).toEqual({
      skills: [],
      bundles: [],
      files: [],
      skipped: ['Not A Name: not a name a bundle may have'],
    })
  })

  test('have one fingerprint whatever order their files come in, and another when one changes', async () => {
    const files = resolveSkills(RUN, [house]).files

    const changed = resolveSkills(RUN, [
      defineSkillBundle('house', { style: { 'SKILL.md': `${STYLE}\nMore.` } }),
    ]).files

    expect(await filesDigest(files)).toBe(await filesDigest(files.toReversed()))
    expect(await filesDigest(files)).not.toBe(await filesDigest(changed))
  })

  test('are named to an agent with where each is, and not at all when there are none', () => {
    const text = skillsInstructions(resolveSkills(RUN, [house]).skills)

    expect(text).toContain(`- house:style: How this team writes TypeScript.`)
    expect(text).toContain(`${skillsRoot(RUN)}/house/skills/style/SKILL.md`)
    expect(skillsInstructions([])).toBe('')
  })

  test('are listed by name alone, the last first, once the list is over its budget', () => {
    const skills = resolveSkills(RUN, [house, other]).skills
    const whole = skillsInstructions(skills)
    const size = (text: string) => lines(text).reduce((sum, line) => sum + line.length + 1, 0)
    const cut = skillsInstructions(skills, { budget: size(whole) - 1 })
    const bare = skillsInstructions(skills, { budget: 0 })

    expect(whole).not.toContain('INDEX.md')
    expect(lines(cut).map((line) => line.includes(': '))).toEqual([true, true, false])
    expect(cut).toContain(`- other:testing (${skillsRoot(RUN)}/other/skills/testing/SKILL.md)`)
    expect(cut).toEndWith(`are described in ${skillsRoot(RUN)}/INDEX.md.`)

    expect(lines(bare).map((line) => line.slice(2).split(' ')[0])).toEqual(
      skills.map((skill) => skill.name),
    )
  })

  test('are only pointed at for an agent that loads them itself', () => {
    const text = skillsInstructions(resolveSkills(RUN, [house, other]).skills, { loaded: true })

    expect(text).toContain('<bundle>:<skill>')
    expect(text).toContain(`${skillsRoot(RUN)}/INDEX.md`)
    expect(text).not.toContain('How to test.')
    expect(skillsInstructions([], { loaded: true })).toBe('')
  })
})

describe('an archive of files', () => {
  test('reads back as it was written, long paths included', () => {
    const deep = `${'d'.repeat(60)}/${'e'.repeat(60)}/file.md`

    const entries = [
      { path: 'a/SKILL.md', content: new TextEncoder().encode('alpha') },
      { path: deep, content: new TextEncoder().encode('x'.repeat(1300)) },
    ]

    const archive = packTar(entries)

    expect(parseTar(archive.buffer)).toEqual([
      { path: 'a/SKILL.md', content: 'alpha' },
      { path: deep, content: 'x'.repeat(1300) },
    ])
  })

  test('refuses a path no header holds', () => {
    expect(tarPathFits('n'.repeat(101))).toBe(false)
    expect(tarPathFits(`${'p'.repeat(156)}/name`)).toBe(false)
    expect(tarPathFits(`${'p'.repeat(155)}/${'n'.repeat(100)}`)).toBe(true)
  })
})

/** A sandbox whose /workspace is a temporary directory. */
function tempSandbox() {
  const root = tempRoot()
  const at = (path: string) => path.replaceAll('/workspace', join(root, 'workspace'))

  mkdirSync(at('/workspace'), { recursive: true })

  const host: SandboxHost = {
    async exec(argv, options) {
      // The workspace runs commands under `timeout`, which this machine may not have.
      const command = argv[0] === 'timeout' ? argv.slice(4) : argv

      const result = Bun.spawnSync(
        command.map((part) => at(part)),
        {
          cwd: options?.cwd === undefined ? at('/workspace') : at(options.cwd),
          env: { PATH: process.env.PATH ?? '', HOME: root, ...options?.env },
        },
      )

      return {
        output: async () => ({
          stdout: new Uint8Array(result.stdout).buffer,
          stderr: new Uint8Array(result.stderr).buffer,
          exitCode: result.exitCode,
        }),
      }
    },
    readFile: async (path) => readFileSync(at(path), 'utf8'),
    writeFile: async (path, content) => writeFileSync(at(path), content),
    readBytes: async (path) => new Uint8Array(readFileSync(at(path))),
    writeBytes: async (path, content) => writeFileSync(at(path), content),
    mkdir: async (path) => {
      mkdirSync(at(path), { recursive: true })
    },
  }

  return { at, workspace: new ContainerWorkspace(async () => host, fakeEnv()) }
}

const styleFiles = (body: string) =>
  resolveSkills(RUN, [
    defineSkillBundle('house', {
      style: { 'SKILL.md': `${STYLE}\n${body}`, 'references/naming.md': 'Names.' },
    }),
  ]).files

describe('placing files in a sandbox', () => {
  test('writes them all, and a second placing replaces the first', async () => {
    const { at, workspace } = tempSandbox()
    const root = skillsRoot(RUN)

    await placeFiles(workspace, 'container', root, styleFiles('First.'))

    const style = `${root}/house/skills/style`

    expect(readFileSync(at(`${style}/SKILL.md`), 'utf8')).toContain('First.')
    expect(readFileSync(at(`${style}/references/naming.md`), 'utf8')).toBe('Names.')
    expect(readFileSync(at(`${root}/INDEX.md`), 'utf8')).toContain('- house:style (')

    expect(
      JSON.parse(readFileSync(at(`${root}/house/.claude-plugin/plugin.json`), 'utf8')),
    ).toEqual({ name: 'house', version: '0.0.0' })

    await placeFiles(workspace, 'container', root, [
      { path: 'only/SKILL.md', content: new TextEncoder().encode('Second.') },
    ])

    expect(readFileSync(at(`${root}/only/SKILL.md`), 'utf8')).toBe('Second.')
    expect(() => readFileSync(at(`${style}/SKILL.md`), 'utf8')).toThrow()
  })

  test('writes one file at a time where there are no processes', async () => {
    const written = new Map<string, string>()

    await placeFiles(
      {
        writeFile: async (path, content) => {
          written.set(path, content)
        },
        writeBytes: async () => {
          throw new Error('not text')
        },
        exec: async () => {
          throw new Error('no processes')
        },
      },
      'memory',
      skillsRoot(RUN),
      [{ path: 'style/SKILL.md', content: new TextEncoder().encode('Text.') }],
    )

    expect([...written]).toEqual([[`${skillsRoot(RUN)}/style/SKILL.md`, 'Text.']])
  })

  test("only ever replaces one of Shuttle's own directories", async () => {
    expect(isPlaceRoot(skillsRoot(RUN))).toBe(true)
    expect(isPlaceRoot('/workspace/.wt/run1/shop')).toBe(false)
    expect(isPlaceRoot('/workspace/.shuttle/../repos')).toBe(false)

    const { workspace } = tempSandbox()

    expect(placeFiles(workspace, 'container', '/workspace/repos', [])).rejects.toThrow(
      'not a directory Shuttle may replace',
    )
  })
})

describe('a bundle on disk', () => {
  test('is read with every skill folder and its files', async () => {
    const root = tempRoot()

    const write = (path: string, content: string | Uint8Array) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }

    write('style/SKILL.md', STYLE)
    write('style/references/naming.md', 'Names.')
    write('style/assets/logo.bin', new Uint8Array([0, 1, 2]))
    write('not-a-skill/README.md', 'No manifest.')
    write('.hidden/SKILL.md', STYLE)

    const bundle = await readSkillBundle('house', root)

    expect(bundle.name).toBe('house')
    expect(bundle.skills.map((skill) => skill.name)).toEqual(['style'])

    expect(bundle.skills[0]?.files).toEqual([
      { path: 'SKILL.md', content: STYLE },
      { path: 'assets/logo.bin', content: new Uint8Array([0, 1, 2]) },
      { path: 'references/naming.md', content: 'Names.' },
    ])
  })
})
