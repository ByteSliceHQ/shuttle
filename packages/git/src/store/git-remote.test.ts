import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { gitRemoteStore } from './git-remote'
import { failureOf, storeContract } from './testing/contract'
import { processGitRunner, runSync, serveGit, type GitServer } from './testing/smart-http'

const RUN = 'o-org1-session_1'

const site: RepoRef = {
  id: 'r9',
  dir: 'site',
  label: 'Site',
  defaultBranch: 'main',
  private: true,
  origin: { kind: 'store' },
  store: { repoName: 'acme/site' },
  hostRef: null,
}

/** A served repository whose `main` holds one commit with README.md and src/a.txt. */
function seeded(
  server: GitServer,
  name: string,
  options?: { readonly denyNonFastForwards?: boolean },
) {
  const bare = server.create(name, options)
  const work = mkdtempSync(join(tmpdir(), 'shuttle-seed-'))

  mkdirSync(join(work, 'src'))
  writeFileSync(join(work, 'README.md'), 'base\n')
  writeFileSync(join(work, 'src/a.txt'), 'a\n')
  runSync(['git', 'init', '-q', '-b', 'main'], work, work)
  runSync(['git', 'add', '-A'], work, work)

  runSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'],
    work,
    work,
  )

  runSync(['git', 'push', '-q', bare, 'main'], work, work)

  const base = runSync(['git', 'rev-parse', 'HEAD'], work, work)

  rmSync(work, { recursive: true, force: true })

  return { bare, base }
}

function harnessFor(movesBranches: boolean) {
  return async () => {
    const server = serveGit()
    const { bare, base } = seeded(server, 'acme/site', { denyNonFastForwards: !movesBranches })
    const cache = mkdtempSync(join(tmpdir(), 'shuttle-runner-'))

    const store = gitRemoteStore({
      movesBranches,
      git: processGitRunner(cache),
      remote: async (request) => ({
        url: server.url(request.repo.store?.repoName ?? ''),
        headers: { Authorization: `Bearer ${server.token}` },
        expiresAt: Date.now() + 300_000,
        writableRefs:
          request.purpose === 'read'
            ? []
            : request.purpose === 'session'
              ? [`refs/heads/sessions/${request.runId}/*`]
              : [`refs/heads/${request.branch ?? ''}`],
      }),
    })

    return {
      store,
      repo: site,
      runId: RUN,
      base,
      setBranch: async (name: string, sha: string) => {
        runSync(['git', 'update-ref', `refs/heads/${name}`, sha], bare, bare)
      },
      close: async () => {
        server.stop()
        rmSync(cache, { recursive: true, force: true })
      },
    }
  }
}

storeContract('a smart-HTTP remote that moves branches', harnessFor(true))
storeContract('a smart-HTTP remote that never moves branches', harnessFor(false))

describe('a smart-HTTP remote', () => {
  test('every request carries the headers the host gave, and no git argument holds them', async () => {
    const server = serveGit()
    const { base } = seeded(server, 'acme/site')
    const cache = mkdtempSync(join(tmpdir(), 'shuttle-runner-'))
    const runner = processGitRunner(cache)

    try {
      const store = gitRemoteStore({
        movesBranches: true,
        git: runner,
        remote: async () => ({
          url: server.url('acme/site'),
          headers: { Authorization: `Bearer ${server.token}` },
          expiresAt: Date.now() + 300_000,
          writableRefs: [],
        }),
      })

      const reader = await store.reader({ runId: RUN, repo: site })

      expect(await reader.tree(base)).not.toBeNull()
      expect(server.requests.length).toBeGreaterThan(0)
      expect(server.requests.every((request) => request.authorized)).toBe(true)
      expect(runner.calls.flat().some((arg) => arg.includes(server.token))).toBe(false)
    } finally {
      server.stop()
      rmSync(cache, { recursive: true, force: true })
    }
  })

  test('refuses a publish remote that may not write the branch', async () => {
    const server = serveGit()

    seeded(server, 'acme/site')

    const cache = mkdtempSync(join(tmpdir(), 'shuttle-runner-'))

    try {
      const store = gitRemoteStore({
        movesBranches: true,
        git: processGitRunner(cache),
        remote: async () => ({
          url: server.url('acme/site'),
          headers: { Authorization: `Bearer ${server.token}` },
          expiresAt: Date.now() + 300_000,
          writableRefs: ['refs/heads/other'],
        }),
      })

      expect(
        await failureOf(
          store.remote({ runId: RUN, repo: site, purpose: 'publish', branch: 'changes/one' }),
        ),
      ).toContain('may not write refs/heads/changes/one')
    } finally {
      server.stop()
      rmSync(cache, { recursive: true, force: true })
    }
  })

  test('puts session work under the prefix the host names', () => {
    const store = gitRemoteStore({
      movesBranches: false,
      git: processGitRunner(mkdtempSync(join(tmpdir(), 'shuttle-runner-'))),
      sessionRefs: (runId) => `refs/shuttle/sessions/${runId}/`,
      remote: async () => {
        throw new Error('not asked')
      },
    })

    expect(store.sessionRefs(RUN)).toEqual({
      push: `refs/shuttle/sessions/${RUN}/`,
      read: `refs/shuttle/sessions/${RUN}/`,
    })
  })
})
