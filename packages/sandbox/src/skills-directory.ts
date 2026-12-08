import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { defineSkillBundle, SKILL_FILE, type SkillBundle } from './skills'
import { isBinary } from './tar'

/**
 * Reads a bundle from a directory on disk: every folder in it that has a `SKILL.md` is a skill,
 * with all the files under it. For a build script or a server with a file system; a Worker has
 * none, so a host on one runs this while it builds and ships what it returns (text files as
 * strings, the rest as bytes).
 */

async function filesUnder(
  directory: string,
  prefix = '',
): Promise<Record<string, string | Uint8Array>> {
  const files: Record<string, string | Uint8Array> = {}
  const entries = await readdir(directory, { withFileTypes: true })

  for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`

    if (entry.isDirectory()) {
      Object.assign(files, await filesUnder(join(directory, entry.name), path))
    } else if (entry.isFile()) {
      const bytes = new Uint8Array(await readFile(join(directory, entry.name)))

      files[path] = isBinary(bytes) ? bytes : new TextDecoder().decode(bytes)
    }
  }

  return files
}

/** The bundle named `name` whose skills are the folders of `directory`. Dot folders are left out. */
export async function readSkillBundle(name: string, directory: string): Promise<SkillBundle> {
  const skills: Record<string, Record<string, string | Uint8Array>> = {}
  const entries = await readdir(directory, { withFileTypes: true })

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue
    }

    const files = await filesUnder(join(directory, entry.name))

    if (files[SKILL_FILE] !== undefined) {
      skills[entry.name] = files
    }
  }

  return defineSkillBundle(name, skills)
}
