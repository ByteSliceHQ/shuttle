import { tarPathFits } from './tar'

/**
 * Skills: folders of instructions and the files that go with them, which a host gives a session
 * so its agents write the code the host wants written. A skill is a folder with a `SKILL.md`
 * (front matter naming and describing it, then the instructions) and whatever that file points
 * at: references, templates, scripts. A bundle is a named set of skills a host hands over
 * together.
 *
 * A session's skills are copied into its sandbox when the sandbox is prepared, into the
 * session's own folder beside its worktree and never inside it, so they are not part of its
 * changes. Each bundle is laid out as a plugin (`<bundle>/skills/<skill>/SKILL.md`), which is
 * the form an agent with skills of its own loads as it stands, and a skill is known everywhere
 * as `<bundle>:<skill>`, so two bundles may each have a skill of one name. An agent that loads
 * plugins is given the bundles; every other agent is told which skills there are and where. It
 * opens one when the work calls for it, so a skill costs a line of context until it is used.
 */

/** One file of a skill. `path` is relative to the skill's folder. */
export interface SkillFile {
  readonly path: string
  readonly content: string | Uint8Array
}

export interface Skill {
  /** The skill's folder name: lower-case letters, digits, `.`, `_` and `-`. */
  readonly name: string
  /** When to use it. This line, and not the skill's body, is what an agent always sees. */
  readonly description: string
  /** The skill's files, `SKILL.md` among them. */
  readonly files: readonly SkillFile[]
}

export interface SkillBundle {
  readonly name: string
  readonly skills: readonly Skill[]
}

/** What a session's skills are asked for with. */
export interface SkillsRequest {
  readonly runId: string
  readonly orgId: string | null
  /** The session's environment scope, opaque to Shuttle. Null when it has none. */
  readonly scope: string | null
  /** What the host attached to the session when it started it. */
  readonly metadata: Readonly<Record<string, string>>
}

/**
 * The host port that says which skills a session gets. Asked when a session's sandbox is
 * prepared, so what it answers may differ by organization, scope or session. The order of the
 * bundles is the host's order of importance: when there are more skills than an agent's list
 * has room for, the last bundles' skills are the first to be listed by name alone.
 */
export interface SkillsPort {
  bundles(request: SkillsRequest): Promise<readonly SkillBundle[]>
}

/** A skill as it stands in a sandbox. */
export interface PlacedSkill {
  /** What the skill is called everywhere: `<bundle>:<skill>`. */
  readonly name: string
  readonly description: string
  /** The bundle it came from. */
  readonly bundle: string
  /** Its folder in the sandbox. */
  readonly path: string
}

/** A bundle as it stands in a sandbox: a plugin's folder, its skills under `skills/`. */
export interface PlacedBundle {
  readonly name: string
  readonly path: string
}

/** One file to write under a root directory. */
export interface PlacedFile {
  /** Relative to the root. */
  readonly path: string
  readonly content: Uint8Array
}

export class SkillInvalid extends Error {
  override readonly name = 'SkillInvalid'
}

export const SKILL_FILE = 'SKILL.md'
export const SKILLS_INDEX_FILE = 'INDEX.md'

/** What a skill or a bundle may be named. */
export const SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** The longest description an agent is shown; a longer one is cut. */
export const MAX_SKILL_DESCRIPTION = 1024

/** The most skills one session is given. */
export const MAX_SKILLS = 200

/** The most all of a session's skill files may weigh together. */
export const MAX_SKILLS_BYTES = 16 * 1024 * 1024

/**
 * The most characters the list of skills in an agent's standing instructions may come to. Past
 * it, skills are listed by name alone, the last first; their descriptions stay in the index.
 */
export const SKILLS_LIST_BUDGET = 8000

/** Where a bundle says it is a plugin, for an agent that loads plugins. */
export const BUNDLE_MANIFEST_FILE = '.claude-plugin/plugin.json'

/** The folder of a bundle that holds its skills. */
export const BUNDLE_SKILLS_FOLDER = 'skills'

const PATH_SEGMENT = /^[A-Za-z0-9._@+-][A-Za-z0-9._@+ -]*$/

/** Where a session's skills are in its sandbox: its own folder, beside its worktree. */
export function skillsRoot(runId: string): string {
  return `/workspace/.shuttle/${runId}/skills`
}

/** What a bundle's skill is called: `<bundle>:<skill>`. */
export function skillName(bundle: string, skill: string): string {
  return `${bundle}:${skill}`
}

/** The bundles a session's skills came from, in order, as the folders an agent loads. */
export function skillBundles(
  runId: string,
  skills: readonly PlacedSkill[],
): readonly PlacedBundle[] {
  const root = skillsRoot(runId)

  return [...new Set(skills.map((skill) => skill.bundle))].map((name) => ({
    name,
    path: `${root}/${name}`,
  }))
}

/** True for a file path that stays inside its skill's folder and is plain enough to write. */
export function isSkillFilePath(path: string): boolean {
  const segments = path.split('/')

  return (
    path.length <= 200 &&
    segments.every((segment) => segment !== '.' && segment !== '..' && PATH_SEGMENT.test(segment))
  )
}

function unquote(value: string): string {
  const trimmed = value.trim()
  const quote = trimmed.at(0)

  return trimmed.length >= 2 && (quote === '"' || quote === "'") && trimmed.at(-1) === quote
    ? trimmed.slice(1, -1)
    : trimmed
}

/** What Shuttle reads of a `SKILL.md`'s front matter. */
export interface SkillFrontMatter {
  readonly name?: string
  readonly description?: string
}

/**
 * The name and description in the front matter of a `SKILL.md`: the `key: value` lines between
 * its opening and closing `---`. A value that runs on over indented lines (or is written as a
 * `>` or `|` block) is joined with spaces. Neither, when the file has no front matter.
 */
export function skillFrontMatter(markdown: string): SkillFrontMatter {
  const lines = markdown.replace(/^\uFEFF/, '').split(/\r?\n/)

  if (lines[0]?.trim() !== '---') {
    return {}
  }

  const fields = new Map<string, string>()
  let key: string | null = null

  for (const line of lines.slice(1)) {
    if (line.trim() === '---') {
      break
    }

    const field = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/.exec(line)

    if (field !== null) {
      const [, name = '', rest = ''] = field
      const value = rest.trim()

      key = name
      fields.set(name, /^[>|][+-]?$/.test(value) ? '' : unquote(value))

      continue
    }

    if (key !== null && /^\s+\S/.test(line)) {
      fields.set(key, [fields.get(key) ?? '', line.trim()].filter((part) => part !== '').join(' '))
    }
  }

  return { name: fields.get('name'), description: fields.get('description') }
}

function textOf(content: string | Uint8Array): string {
  return content instanceof Uint8Array ? new TextDecoder().decode(content) : content
}

function bytesOf(content: string | Uint8Array): Uint8Array {
  return content instanceof Uint8Array ? content : new TextEncoder().encode(content)
}

/**
 * A skill from its folder's files, by path. Its description is read from the front matter of its
 * `SKILL.md`, and so is its name when none is given. Refuses a folder with no `SKILL.md`, a
 * skill with no description, and a name or a path that could not be written.
 */
export function defineSkill(
  files: Readonly<Record<string, string | Uint8Array>>,
  name?: string,
): Skill {
  const manifest = files[SKILL_FILE]

  if (manifest === undefined) {
    throw new SkillInvalid(`a skill needs a ${SKILL_FILE}${name === undefined ? '' : `: ${name}`}`)
  }

  const fields = skillFrontMatter(textOf(manifest))
  const named = name ?? fields.name ?? ''
  const description = (fields.description ?? '').trim()

  if (!SKILL_NAME.test(named)) {
    throw new SkillInvalid(
      `a skill's name is lower-case letters, digits, ".", "_" and "-", at most 64: ${JSON.stringify(named)}`,
    )
  }

  if (description === '') {
    throw new SkillInvalid(`${named}: ${SKILL_FILE} needs a description in its front matter`)
  }

  const paths = Object.keys(files).toSorted()
  const refused = paths.find((path) => !isSkillFilePath(path))

  if (refused !== undefined) {
    throw new SkillInvalid(`${named}: ${JSON.stringify(refused)} is not a path inside the skill`)
  }

  return {
    name: named,
    description,
    files: paths.map((path) => ({ path, content: files[path] ?? '' })),
  }
}

/**
 * A bundle from its skills' folders: for each folder name, that skill's files by path.
 *
 *   defineSkillBundle('acme', { 'house-style': { 'SKILL.md': '---\ndescription: …\n---\n…' } })
 */
export function defineSkillBundle(
  name: string,
  skills: Readonly<Record<string, Readonly<Record<string, string | Uint8Array>>>>,
): SkillBundle {
  if (!SKILL_NAME.test(name)) {
    throw new SkillInvalid(
      `a bundle's name is lower-case letters, digits, ".", "_" and "-", at most 64: ${JSON.stringify(name)}`,
    )
  }

  return {
    name,
    skills: Object.keys(skills)
      .toSorted()
      .map((skill) => defineSkill(skills[skill] ?? {}, skill)),
  }
}

/** A skills port that gives every session the same bundles. */
export function fixedSkills(bundles: readonly SkillBundle[]): SkillsPort {
  return { bundles: async () => bundles }
}

/** What a session's bundles come to once they are checked and laid out for a sandbox. */
export interface ResolvedSkills {
  readonly skills: readonly PlacedSkill[]
  /** The bundles that have a skill placed, in the host's order. */
  readonly bundles: readonly PlacedBundle[]
  /** Every file to write under the skills root, the index among them. Empty with no skills. */
  readonly files: readonly PlacedFile[]
  /** What was left out, and why: one line each. */
  readonly skipped: readonly string[]
}

function oneLine(text: string): string {
  const flat = text.replaceAll(/\s+/g, ' ').trim()

  return flat.length > MAX_SKILL_DESCRIPTION ? `${flat.slice(0, MAX_SKILL_DESCRIPTION - 1)}…` : flat
}

/** The index written beside a session's skills, for an agent that looks before it is told. */
export function skillsIndex(skills: readonly PlacedSkill[]): string {
  return [
    '# Skills',
    '',
    `Each bundle is a folder here, and each of its skills a folder under its ${BUNDLE_SKILLS_FOLDER}/. Read a skill's ${SKILL_FILE} before work it describes, and follow it. A skill's other files are opened only when its ${SKILL_FILE} points at them.`,
    '',
    ...skills.map((skill) => `- ${skill.name} (${skill.path}/${SKILL_FILE}): ${skill.description}`),
    '',
  ].join('\n')
}

/**
 * Checks a session's bundles and lays their files out under the skills root. Nothing here fails
 * a session: a skill that cannot be placed is left out and named in `skipped`.
 */
export function resolveSkills(runId: string, bundles: readonly SkillBundle[]): ResolvedSkills {
  const root = skillsRoot(runId)
  const skills: PlacedSkill[] = []
  const files: PlacedFile[] = []
  const skipped: string[] = []
  const taken = new Set<string>()
  let bytes = 0

  for (const bundle of bundles) {
    if (!SKILL_NAME.test(bundle.name)) {
      skipped.push(`${bundle.name}: not a name a bundle may have`)
      continue
    }

    for (const skill of bundle.skills) {
      const name = skillName(bundle.name, skill.name)
      const folder = `${bundle.name}/${BUNDLE_SKILLS_FOLDER}/${skill.name}`
      const description = oneLine(skill.description)

      if (!SKILL_NAME.test(skill.name)) {
        skipped.push(`${name}: not a name a skill may have`)
        continue
      }

      if (taken.has(name)) {
        skipped.push(`${name}: the bundle already has a skill of this name`)
        continue
      }

      if (description === '' || !skill.files.some((file) => file.path === SKILL_FILE)) {
        skipped.push(`${name}: needs a ${SKILL_FILE} and a description`)
        continue
      }

      if (skills.length >= MAX_SKILLS) {
        skipped.push(`${name}: a session is given at most ${MAX_SKILLS} skills`)
        continue
      }

      const refused = skill.files.find(
        (file) => !isSkillFilePath(file.path) || !tarPathFits(`${folder}/${file.path}`),
      )

      if (refused !== undefined) {
        skipped.push(`${name}: ${JSON.stringify(refused.path)} is not a path a skill may have`)
        continue
      }

      const own = skill.files.map((file) => ({
        path: `${folder}/${file.path}`,
        content: bytesOf(file.content),
      }))

      const weight = own.reduce((sum, file) => sum + file.content.byteLength, 0)

      if (bytes + weight > MAX_SKILLS_BYTES) {
        skipped.push(`${name}: a session's skills weigh at most ${MAX_SKILLS_BYTES} bytes`)
        continue
      }

      bytes += weight
      taken.add(name)
      files.push(...own)
      skills.push({ name, description, bundle: bundle.name, path: `${root}/${folder}` })
    }
  }

  const placed = skillBundles(runId, skills)

  for (const bundle of placed) {
    files.push({
      path: `${bundle.name}/${BUNDLE_MANIFEST_FILE}`,
      content: bytesOf(`${JSON.stringify({ name: bundle.name, version: '0.0.0' }, null, 2)}\n`),
    })
  }

  if (skills.length > 0) {
    files.push({ path: SKILLS_INDEX_FILE, content: bytesOf(skillsIndex(skills)) })
  }

  return { skills, bundles: placed, files, skipped }
}

/** A fingerprint of a set of files: the same files, in any order, give the same one. */
export async function filesDigest(files: readonly PlacedFile[]): Promise<string> {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []

  for (const file of files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    parts.push(encoder.encode(`${file.path}\n${file.content.byteLength}\n`), file.content)
  }

  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let offset = 0

  for (const part of parts) {
    joined.set(part, offset)
    offset += part.byteLength
  }

  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', joined))

  return [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** How an agent is told of a session's skills. */
export interface SkillsInstructionsOptions {
  /**
   * True for an agent that is given the bundles to load itself. It lists and opens skills in its
   * own way, so it is only told that they are there and where to look if they are not.
   */
  readonly loaded?: boolean
  /** The most characters the list may come to. */
  readonly budget?: number
}

/**
 * The standing instructions that tell an agent which skills the session has. Empty with none, so
 * a session without skills is told nothing. A list longer than the budget loses descriptions,
 * the last skills' first; no skill loses its name.
 */
export function skillsInstructions(
  skills: readonly PlacedSkill[],
  options: SkillsInstructionsOptions = {},
): string {
  const first = skills[0]

  if (first === undefined) {
    return ''
  }

  const index = `${first.path.slice(0, first.path.indexOf(`/${first.bundle}/`))}/${SKILLS_INDEX_FILE}`

  if (options.loaded === true) {
    return `This session has skills, loaded for you as plugins and named <bundle>:<skill>. Use one before work it describes. If they are not among your skills, ${index} lists each with its ${SKILL_FILE}: read that file and follow it. Do not edit a skill, and do not copy one into the worktree.`
  }

  const intro = `This session has skills: instructions for particular kinds of work, each in a folder of its own outside your working directory. Before work that a skill below describes, read its ${SKILL_FILE} and follow it; open the other files in its folder only when that file points at them. Do not edit a skill, and do not copy one into the worktree.`

  const lines = skills.map(
    (skill) => `- ${skill.name}: ${skill.description} (${skill.path}/${SKILL_FILE})`,
  )

  const budget = options.budget ?? SKILLS_LIST_BUDGET
  let size = lines.reduce((sum, line) => sum + line.length + 1, 0)
  let cut = false

  for (let at = skills.length - 1; at >= 0 && size > budget; at -= 1) {
    const skill = skills[at]
    const line = lines[at]

    if (skill === undefined || line === undefined) {
      continue
    }

    const short = `- ${skill.name} (${skill.path}/${SKILL_FILE})`

    size -= line.length - short.length
    lines[at] = short
    cut = true
  }

  return [
    intro,
    ...lines,
    ...(cut ? [`Skills listed by name alone are described in ${index}.`] : []),
  ].join('\n')
}
