import { afterEach, describe, expect, test } from 'bun:test'

import type { RepoRef } from '@shuttle/core/repo-ref'

import { mayWrite, type StoreAccess, type StorePublishRequest } from '../port'

/**
 * What every git store must do, whichever host it is. Each implementation runs this suite against
 * a repository whose `main` holds one commit (`base`) with `README.md` ("base\n") and `src/a.txt`
 * ("a\n").
 */
export interface StoreHarness {
  readonly store: StoreAccess
  readonly repo: RepoRef
  readonly runId: string
  /** The one commit on `main`. */
  readonly base: string
  /** Points a branch at a commit, as someone else's write would. */
  setBranch(name: string, sha: string): Promise<void>
  close(): Promise<void>
}

const text = new TextDecoder()

/** The message a promise rejects with. Fails when it resolves, so tests can assert on the reason. */
export async function failureOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause)
  }

  throw new Error('expected the promise to reject, but it resolved')
}

export function storeContract(name: string, open: () => Promise<StoreHarness>): void {
  describe(`${name}: the git store contract`, () => {
    const opened: StoreHarness[] = []

    const harness = async () => {
      const made = await open()

      opened.push(made)

      return made
    }

    afterEach(async () => {
      for (const made of opened.splice(0)) {
        await made.close()
      }
    })

    const publish = (made: StoreHarness, overrides: Partial<StorePublishRequest> = {}) =>
      made.store.publish({
        runId: made.runId,
        repo: made.repo,
        baseSha: made.base,
        branch: 'changes/one',
        expected: null,
        message: 'Change one',
        files: [
          { path: 'new.txt', status: 'added', content: 'new\n' },
          { path: 'README.md', status: 'modified', content: 'changed\n' },
          { path: 'src/a.txt', status: 'deleted', content: null },
        ],
        ...overrides,
      })

    test('a read remote is an HTTP URL with headers that have not expired, and may write nothing', async () => {
      const made = await harness()

      const remote = await made.store.remote({
        runId: made.runId,
        repo: made.repo,
        purpose: 'read',
      })

      expect(remote.url).toMatch(/^https?:\/\//)
      expect(remote.url).not.toContain('@')
      expect(Object.keys(remote.headers).length).toBeGreaterThan(0)
      expect(remote.expiresAt).toBeGreaterThan(Date.now())
      expect(remote.writableRefs).toEqual([])
    })

    test("a session remote may write the session's own refs and no branch", async () => {
      const made = await harness()

      const remote = await made.store.remote({
        runId: made.runId,
        repo: made.repo,
        purpose: 'session',
      })

      const { push } = made.store.sessionRefs(made.runId)

      expect(push.endsWith('/')).toBe(true)
      expect(mayWrite(remote.writableRefs, `${push}w/site`)).toBe(true)
      expect(mayWrite(remote.writableRefs, 'refs/heads/main')).toBe(false)
    })

    test('a publish remote may write its one branch', async () => {
      const made = await harness()

      const remote = await made.store.remote({
        runId: made.runId,
        repo: made.repo,
        purpose: 'publish',
        branch: 'changes/one',
      })

      expect(mayWrite(remote.writableRefs, 'refs/heads/changes/one')).toBe(true)
      expect(mayWrite(remote.writableRefs, 'refs/heads/main')).toBe(false)
    })

    test('reads where a branch is, and null for one that does not exist', async () => {
      const made = await harness()
      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })

      expect(await reader.head('refs/heads/main')).toBe(made.base)
      expect(await reader.head('refs/heads/nowhere')).toBeNull()
    })

    test('reads a commit, and null for one the store does not have', async () => {
      const made = await harness()
      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })
      const commit = await reader.commit(made.base)

      expect(commit?.sha).toBe(made.base)
      expect(commit?.parents).toEqual([])
      expect(commit?.committedAt).toBeGreaterThan(0)
      expect(await reader.commit('f'.repeat(40))).toBeNull()
    })

    test('lists every file of a tree, at any depth, and reads one', async () => {
      const made = await harness()
      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })
      const tree = await reader.tree(made.base)

      expect(tree?.map((entry) => entry.path).toSorted()).toEqual(['README.md', 'src/a.txt'])

      expect(text.decode((await reader.file(made.base, 'src/a.txt')) ?? new Uint8Array())).toBe(
        'a\n',
      )

      expect(await reader.file(made.base, 'missing.txt')).toBeNull()
      expect(await reader.tree('refs/heads/nowhere')).toBeNull()
    })

    test('publishes one commit on a new branch from the base, moving no other ref', async () => {
      const made = await harness()
      const published = await publish(made)
      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })

      expect(await reader.head('refs/heads/changes/one')).toBe(published.sha)
      expect(await reader.head('refs/heads/main')).toBe(made.base)
      expect((await reader.commit(published.sha))?.parents).toEqual([made.base])

      expect((await reader.tree(published.sha))?.map((entry) => entry.path).toSorted()).toEqual([
        'README.md',
        'new.txt',
      ])

      expect(text.decode((await reader.file(published.sha, 'README.md')) ?? new Uint8Array())).toBe(
        'changed\n',
      )
    })

    test('says how a published commit differs from its base, file by file', async () => {
      const made = await harness()
      const published = await publish(made)
      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })
      const diff = await reader.diff(made.base, published.sha)

      expect(diff.map((file) => [file.path, file.status])).toEqual([
        ['README.md', 'modified'],
        ['new.txt', 'added'],
        ['src/a.txt', 'deleted'],
      ])

      expect(diff.find((file) => file.path === 'new.txt')?.patch).toContain('+new')

      const one = await reader.diff(made.base, published.sha, ['new.txt'])

      expect(one.map((file) => file.path)).toEqual(['new.txt'])
    })

    test('publishes again on top of where the branch is', async () => {
      const made = await harness()
      const first = await publish(made)

      const second = await publish(made, {
        baseSha: first.sha,
        expected: first.sha,
        message: 'Change two',
        files: [{ path: 'new.txt', status: 'modified', content: 'newer\n' }],
      })

      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })

      expect(await reader.head('refs/heads/changes/one')).toBe(second.sha)
      expect((await reader.commit(second.sha))?.parents).toEqual([first.sha])
    })

    test('never writes over a branch that is not where it was expected', async () => {
      const made = await harness()
      const first = await publish(made)

      await made.setBranch('changes/two', first.sha)

      expect(
        await failureOf(
          publish(made, { branch: 'changes/two', expected: null, message: 'Change two' }),
        ),
      ).not.toBe('')

      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })

      expect(await reader.head('refs/heads/changes/two')).toBe(first.sha)
    })

    test('moves a branch back to a new base only when the store moves branches', async () => {
      const made = await harness()
      const first = await publish(made)
      const reader = await made.store.reader({ runId: made.runId, repo: made.repo })
      const moved = () => publish(made, { expected: first.sha, message: 'Again' })

      if (made.store.movesBranches) {
        const again = await moved()

        expect((await reader.commit(again.sha))?.parents).toEqual([made.base])
        expect(await reader.head('refs/heads/changes/one')).toBe(again.sha)
      } else {
        expect(await failureOf(moved())).not.toBe('')
        expect(await reader.head('refs/heads/changes/one')).toBe(first.sha)
      }
    })
  })
}
