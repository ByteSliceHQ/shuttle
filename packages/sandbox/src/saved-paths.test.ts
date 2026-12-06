import { describe, expect, test } from 'bun:test'

import type { StoreReader } from '@shuttle/git/store/port'

import { sandboxPathsEtag, savedPaths, savedPathsEtag, type PathsCache } from './saved-paths'
import type { SavedRepo } from './saved-work'

/** A cache that keeps what it is given, as the Workers Cache API does for one key. */
function memoryCache(): PathsCache {
  const kept = new Map<string, string>()

  return {
    match: async (request) => {
      const body = kept.get(request.url)

      return body === undefined ? undefined : new Response(body)
    },
    put: async (request, response) => {
      kept.set(request.url, await response.text())
    },
  }
}

/** What a reader is never asked for in these tests. */
async function unused(): Promise<never> {
  throw new Error('not read')
}

/** A store reader that lists two files and node_modules, and counts how often it lists. */
function countingReader() {
  const refs: string[] = []
  const calls = { lists: 0, refs }

  const reader: StoreReader = {
    head: unused,
    commit: unused,
    file: unused,
    diff: unused,
    tree: async (ref) => {
      calls.lists += 1
      calls.refs.push(ref)

      return ['README.md', 'src/app.ts', 'node_modules/x/index.js'].map((path) => ({
        path,
        mode: '100644',
        size: null,
      }))
    },
  }

  return { reader, calls }
}

const repoWith =
  (reader: StoreReader) =>
  (sha: string): SavedRepo => ({
    name: 'web',
    repoName: 'org-web',
    ref: 'refs/shuttle/save',
    baseRef: null,
    sha,
    savedAt: 1,
    reader,
  })

describe('savedPaths', () => {
  test('lists a save once and answers from the cache after that', async () => {
    const cache = memoryCache()
    const { reader, calls } = countingReader()
    const repo = repoWith(reader)

    const first = await savedPaths([repo('abc')], cache)
    const again = await savedPaths([repo('abc')], cache)

    expect(first).toEqual([{ name: 'web', files: ['README.md', 'src/app.ts'], truncated: false }])
    expect(again).toEqual(first)
    expect(calls.lists).toBe(1)
    // The commit the list is kept under, not the save's ref, which may have moved on.
    expect(calls.refs).toEqual(['abc'])
  })

  test('lists again for a new save, and every time with no cache', async () => {
    const cache = memoryCache()
    const { reader, calls } = countingReader()
    const repo = repoWith(reader)

    await savedPaths([repo('abc')], cache)
    await savedPaths([repo('def')], cache)
    await savedPaths([repo('def')], null)

    expect(calls.lists).toBe(3)
  })
})

describe('etags', () => {
  test('name a save by its commits and a listing by what it printed', async () => {
    expect(savedPathsEtag([repoWith(countingReader().reader)('abc')])).toBe('saved:org-web@abc')

    expect(await sandboxPathsEtag('REPO web\nFILE a')).toBe(
      await sandboxPathsEtag('REPO web\nFILE a'),
    )

    expect(await sandboxPathsEtag('REPO web\nFILE a')).not.toBe(
      await sandboxPathsEtag('REPO web\nFILE b'),
    )
  })
})
