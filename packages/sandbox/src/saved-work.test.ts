import { describe, expect, test } from 'bun:test'

import { codeStorageStore } from '@shuttle/git/codestorage/store'
import { codeStorageFake, type FakeTree } from '@shuttle/git/codestorage/testing/fake'
import type { RepoRef } from '@shuttle/git/repo-ref'

import {
  findSavedWork,
  latestSave,
  listSavedFiles,
  readSavedBaseFile,
  readSavedFile,
  savedDiffs,
  savedFileDiff,
  savedRepoSummary,
  type SavedPlace,
} from './saved-work'

const RUN = 'o-orgA-session_1'
const MIRROR = 'org-orgA/acme--glue'

const glue: RepoRef = {
  id: 'github-1',
  dir: 'glue',
  label: 'acme/glue',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'github', owner: 'acme', name: 'glue', repositoryId: '1', installationId: 1 },
  store: { repoName: MIRROR },
  hostRef: null,
}

/**
 * A store holding `repoName`, whose session refs hold a save of `saved` on top of `start`. With
 * `withBase` false the save carries no starting point, as saves made before one was recorded.
 */
async function place(
  repoName: string,
  dir: string,
  start: FakeTree,
  saved: FakeTree | null,
  withBase = true,
): Promise<SavedPlace & { readonly sha: string | null }> {
  const fake = codeStorageFake({ repoName, baseTree: start })
  const store = codeStorageStore(fake.tokens, { connect: () => fake.client })
  const repo = { ...glue, dir, store: { repoName } }

  const sha =
    saved === null ? null : fake.saveEphemeral(`sessions/${RUN}/w/${dir}`, fake.baseSha, saved)

  if (withBase && saved !== null) {
    fake.ephemeral.set(`sessions/${RUN}/x/${dir}`, fake.baseSha)
  }

  return {
    repoName,
    reader: await store.reader({ runId: RUN, repo }),
    refs: store.sessionRefs(RUN).read,
    sha,
  }
}

describe('findSavedWork', () => {
  test("a repository's save is found in its store", async () => {
    const mirror = await place(MIRROR, 'glue', { 'a.ts': '' }, { 'a.ts': 'a\n' })

    const [saved] = await findSavedWork(async () => [mirror], [glue])

    expect(saved).toMatchObject({
      name: 'glue',
      repoName: MIRROR,
      ref: `refs/namespaces/ephemeral/refs/heads/sessions/${RUN}/w/glue`,
      baseRef: `refs/namespaces/ephemeral/refs/heads/sessions/${RUN}/x/glue`,
      sha: mirror.sha,
      savedAt: Date.parse('2026-02-03T04:05:06Z'),
    })
  })

  test('a repository with nowhere to keep work has no save', async () => {
    expect(await findSavedWork(async () => [], [{ ...glue, store: null }])).toEqual([])
  })

  test("each repository's save is read from its own store", async () => {
    const docs: RepoRef = {
      ...glue,
      id: 'repo_docs',
      dir: 'docs',
      label: 'Docs',
      origin: { kind: 'store' },
      store: { repoName: 'tenant/docs' },
    }

    const glueStore = await place(MIRROR, 'glue', {}, { 'a.ts': 'glue' })
    const docsStore = await place('tenant/docs', 'docs', {}, { 'b.md': 'docs' })

    const saved = await findSavedWork(
      async (repo) => (repo.id === glue.id ? [glueStore] : [docsStore]),
      [glue, docs],
    )

    expect(saved.map((repo) => repo.repoName)).toEqual([MIRROR, 'tenant/docs'])
    expect(await readSavedFile(saved, 'glue/a.ts')).toBe('glue')
    expect(await readSavedFile(saved, 'docs/b.md')).toBe('docs')
  })

  test('a session with no linked repository saves its demo repository', async () => {
    const scratch = await place('org-orgA/scratch--session_1', 'demo', {}, { 'a.ts': 'a' })
    const [saved] = await findSavedWork(async () => [scratch], [])

    expect(saved?.name).toBe('demo')
    expect(saved?.ref).toBe(`refs/namespaces/ephemeral/refs/heads/sessions/${RUN}/w/demo`)
  })

  test('nothing saved is an empty answer, not an error', async () => {
    const empty = await place(MIRROR, 'glue', {}, null)

    expect(await findSavedWork(async () => [empty], [glue])).toEqual([])
    expect(latestSave([])).toBeNull()
  })
})

describe('reading a save', () => {
  const saved = place(
    MIRROR,
    'glue',
    { 'README.md': '# glue\n' },
    { 'src/app.ts': 'export {}\n', 'README.md': '# glue, changed\n' },
  ).then((mirror) => findSavedWork(async () => [mirror], [glue]))

  test('files are listed under the repository, without directories', async () => {
    expect((await listSavedFiles(await saved)).toSorted()).toEqual([
      'glue/README.md',
      'glue/src/app.ts',
    ])
  })

  test('a file is read by its path under the worktree', async () => {
    expect(await readSavedFile(await saved, 'glue/src/app.ts')).toBe('export {}\n')
    expect(await readSavedFile(await saved, 'glue/missing.ts')).toBeNull()
    expect(await readSavedFile(await saved, 'other/src/app.ts')).toBeNull()
    expect(await readSavedFile(await saved, 'glue')).toBeNull()
  })

  test('changes come back as one diff per repository', async () => {
    const [diff] = await savedDiffs(await saved)

    expect(diff?.name).toBe('glue')
    expect(diff?.diff).toContain('diff --git a/README.md b/README.md\n')
    expect(diff?.diff).toContain('+export {}\n')
  })

  test("a repository's summary lists its files and what the session changed", async () => {
    const [repo] = await saved

    expect(repo && (await savedRepoSummary(repo))).toEqual({
      name: 'glue',
      files: ['README.md', 'src/app.ts'],
      changes: [
        { path: 'README.md', status: 'M' },
        { path: 'src/app.ts', status: 'A' },
      ],
    })
  })

  test("one file's changes are read by its path under the worktree", async () => {
    expect(await savedFileDiff(await saved, 'glue/README.md')).toContain(
      'diff --git a/README.md b/README.md\n',
    )

    expect(await savedFileDiff(await saved, 'other/README.md')).toBe('')
  })

  test('a file can be read as it was when the session started', async () => {
    expect(await readSavedBaseFile(await saved, 'glue/README.md')).toEqual({ content: '# glue\n' })

    // Not there at the start: a new file.
    expect(await readSavedBaseFile(await saved, 'glue/src/app.ts')).toEqual({ content: null })
  })

  test('a save made before the base commit was recorded shows what was uncommitted', async () => {
    // It also uploaded installed dependencies, which are left out when it is read back.
    const older = await place(
      MIRROR,
      'glue',
      { 'a.ts': 'a' },
      { 'a.ts': 'a, edited', 'node_modules/dep/index.js': 'x' },
      false,
    )

    const [repo] = await findSavedWork(async () => [older], [glue])

    expect(repo?.baseRef).toBeNull()
    expect(repo && (await readSavedBaseFile([repo], 'glue/a.ts'))).toBeNull()

    expect(repo && (await savedRepoSummary(repo))).toEqual({
      name: 'glue',
      files: ['a.ts'],
      changes: [{ path: 'a.ts', status: 'M' }],
    })
  })
})
