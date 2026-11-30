import { describe, expect, test } from 'bun:test'

import { NotFoundError } from '@pierre/sdk'

import { scratchRepoName } from '@shuttle/git/codestorage/client'
import { isDemoRepo, type RepoRef } from '@shuttle/git/repo-ref'

import {
  findSavedWork as findSaves,
  latestSave,
  listSavedFiles,
  readSavedBaseFile,
  readSavedFile,
  savedDiffs,
  savedFileDiff,
  savedRepoSummary,
  type SavedRepo,
  type SavedWorkClient,
} from './saved-work'

const ORG = 'orgA'
const RUN = `o-${ORG}-session_1`

const MIRROR = 'org-orgA/acme--glue'
const SCRATCH = scratchRepoName(ORG, RUN)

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
 * The saves a session has, read through `client`: a repository's in its store, the demo
 * repository's in the session's scratch repository.
 */
async function findSavedWork(
  client: SavedWorkClient,
  orgId: string,
  runId: string,
  repos: readonly RepoRef[],
): Promise<SavedRepo[]> {
  expect(orgId).toBe(ORG)

  const { saved } = await findSaves(
    async (repo) =>
      isDemoRepo(repo)
        ? [{ repoName: SCRATCH, client }]
        : repo.store === null
          ? []
          : [{ repoName: repo.store.repoName, client }],
    runId,
    repos,
  )

  return saved
}

const notFound = () => new NotFoundError(404, { message: '404' })

/** Code Storage holding `files` (path to text) on the session's branch in each named repository. */
function storage(repos: Record<string, Record<string, string>>, withBase = true): SavedWorkClient {
  const filesOf = (repoName: string) => {
    const files = repos[repoName]

    if (!files) {
      throw notFound()
    }

    return files
  }

  return {
    repos: {
      branches: {
        get: async ({ repo_name: repoName, name }) => {
          filesOf(repoName)

          // Only saves made since the base commit was recorded carry it.
          if (name.includes('/x/') && !withBase) {
            throw notFound()
          }

          return { branch: { head_sha: `sha-${repoName}` } }
        },
      },
      commits: {
        get: async () => ({ commit: { date: '2026-11-14T02:00:00Z' } }),
      },
      files: {
        async *list({ repo_name: repoName }) {
          yield { path: 'src', type: 'tree' }

          for (const path of Object.keys(filesOf(repoName))) {
            yield { path, type: 'blob' }
          }
        },
        get: async ({ repo_name: repoName, path }) => {
          const text = filesOf(repoName)[path]

          if (text === undefined) {
            throw notFound()
          }

          return new Response(text)
        },
      },
      diff: {
        get: async ({ repo_name: repoName, path: only, base_ref: base }) => ({
          files: Object.keys(filesOf(repoName))
            .filter((path) => !only || only.includes(path))
            .map((path) => ({
              path,
              // Against the session's starting point everything here is new; against its last
              // commit it is an edit.
              state: base ? 'A' : 'M',
              raw: `diff --git a/${path} b/${path}`,
            })),
        }),
      },
    },
  }
}

describe('findSavedWork', () => {
  test("a repository's save is found in its store", async () => {
    const client = storage({ [MIRROR]: { 'a.ts': 'a' } })

    expect(await findSavedWork(client, ORG, RUN, [glue])).toEqual([
      {
        name: 'glue',
        repoName: MIRROR,
        ref: `sessions/${RUN}/w/glue`,
        baseRef: `sessions/${RUN}/x/glue`,
        sha: `sha-${MIRROR}`,
        savedAt: Date.parse('2026-11-14T02:00:00Z'),
      },
    ])
  })

  test('a repository with nowhere to keep work has no save, and no scratch is looked in', async () => {
    const client = storage({ [SCRATCH]: { 'a.ts': 'a' } })

    expect(await findSavedWork(client, ORG, RUN, [{ ...glue, store: null }])).toEqual([])
  })

  test("each repository's save is read with its own store's client", async () => {
    const docs: RepoRef = {
      ...glue,
      id: 'repo_docs',
      dir: 'docs',
      label: 'Docs',
      origin: { kind: 'store' },
      store: { repoName: 'tenant/docs' },
    }

    const glueStore = storage({ [MIRROR]: { 'a.ts': 'glue' } })
    const docsStore = storage({ 'tenant/docs': { 'b.md': 'docs' } })

    const { saved, client } = await findSaves(
      async (repo) =>
        repo.id === glue.id
          ? [{ repoName: MIRROR, client: glueStore }]
          : [{ repoName: 'tenant/docs', client: docsStore }],
      RUN,
      [glue, docs],
    )

    expect(saved.map((repo) => repo.repoName)).toEqual([MIRROR, 'tenant/docs'])
    expect(await readSavedFile(client, saved, 'glue/a.ts')).toBe('glue')
    expect(await readSavedFile(client, saved, 'docs/b.md')).toBe('docs')
  })

  test('a session with no linked repository saves its demo repository', async () => {
    const client = storage({ [SCRATCH]: { 'a.ts': 'a' } })
    const [saved] = await findSavedWork(client, ORG, RUN, [])

    expect(saved?.name).toBe('demo')
    expect(saved?.ref).toBe(`sessions/${RUN}/w/demo`)
  })

  test('nothing saved is an empty answer, not an error', async () => {
    expect(await findSavedWork(storage({}), ORG, RUN, [glue])).toEqual([])
    expect(latestSave([])).toBeNull()
  })
})

describe('reading a save', () => {
  const client = storage({ [MIRROR]: { 'src/app.ts': 'export {}\n', 'README.md': '# glue\n' } })
  const saved = findSavedWork(client, ORG, RUN, [glue])

  test('files are listed under the repository, without directories', async () => {
    expect(await listSavedFiles(client, await saved)).toEqual(['glue/src/app.ts', 'glue/README.md'])
  })

  test('a file is read by its path under the worktree', async () => {
    expect(await readSavedFile(client, await saved, 'glue/src/app.ts')).toBe('export {}\n')
    expect(await readSavedFile(client, await saved, 'glue/missing.ts')).toBeNull()
    expect(await readSavedFile(client, await saved, 'other/src/app.ts')).toBeNull()
    expect(await readSavedFile(client, await saved, 'glue')).toBeNull()
  })

  test('changes come back as one diff per repository', async () => {
    expect(await savedDiffs(client, await saved)).toEqual([
      {
        name: 'glue',
        diff: 'diff --git a/src/app.ts b/src/app.ts\ndiff --git a/README.md b/README.md\n',
      },
    ])
  })

  test("a repository's summary lists its files and what the session changed", async () => {
    const [repo] = await saved

    expect(repo && (await savedRepoSummary(client, repo))).toEqual({
      name: 'glue',
      files: ['src/app.ts', 'README.md'],
      changes: [
        { path: 'src/app.ts', status: 'A' },
        { path: 'README.md', status: 'A' },
      ],
    })
  })

  test("one file's changes are read by its path under the worktree", async () => {
    expect(await savedFileDiff(client, await saved, 'glue/README.md')).toBe(
      'diff --git a/README.md b/README.md\n',
    )

    expect(await savedFileDiff(client, await saved, 'other/README.md')).toBe('')
  })

  test('a file can be read as it was when the session started', async () => {
    expect(await readSavedBaseFile(client, await saved, 'glue/README.md')).toEqual({
      content: '# glue\n',
    })

    // Not there at the start: a new file.
    expect(await readSavedBaseFile(client, await saved, 'glue/new.ts')).toEqual({ content: null })
  })

  test('a save made before the base commit was recorded shows what was uncommitted', async () => {
    // It also uploaded installed dependencies, which are left out when it is read back.
    const older = storage({ [MIRROR]: { 'a.ts': 'a', 'node_modules/dep/index.js': 'x' } }, false)
    const [repo] = await findSavedWork(older, ORG, RUN, [glue])

    expect(repo?.baseRef).toBeNull()
    expect(repo && (await readSavedBaseFile(older, [repo], 'glue/a.ts'))).toBeNull()

    expect(repo && (await savedRepoSummary(older, repo))).toEqual({
      name: 'glue',
      files: ['a.ts'],
      changes: [{ path: 'a.ts', status: 'M' }],
    })
  })
})
