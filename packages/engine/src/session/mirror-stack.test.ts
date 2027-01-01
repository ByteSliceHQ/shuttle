import { afterEach, describe, expect, test } from 'bun:test'

import type { RepoRef } from '@shuttle/core/repo-ref'
import { codeStorageStore } from '@shuttle/git/codestorage/store'
import { codeStorageFake } from '@shuttle/git/codestorage/testing/fake'
import { createStackGitFixture, type StackGitFixture } from '@shuttle/sandbox/stack-git-fixture'

import { githubRepo } from '../testing/repos'
import { storeChangeHost, type ChangeHost } from './change-host'
import { mirrorRepoStack, type MirrorInput, type PublishedLayerResult } from './mirror-stack'
import { stackKey, type SessionStacks } from './stack-state'

const repo = githubRepo('acme', 'glue', { id: 'r1', private: false })

type Tree = Readonly<Record<string, string>>

/** GitHub double that keeps every commit's full tree so PR heads can be compared to local layers. */
function fakeGitHub(baseSha: string, baseTree: Tree) {
  const commits = new Map<string, Tree>([[baseSha, baseTree]])
  const pulls = new Map<number, { head: string; base: string; title: string }>()
  const heads = new Map<string, string>()
  const stacks: { number: number; pulls: number[] }[] = []
  const calls: string[] = []

  const github: ChangeHost = {
    commit: async (input) => {
      calls.push(`commit ${input.branch}`)

      const parent = commits.get(input.baseSha)

      if (!parent) {
        throw new Error(`GitHub has no commit ${input.baseSha}`)
      }

      const tree = { ...parent }

      for (const file of input.files) {
        if (file.content === null) {
          delete tree[file.path]
        } else {
          tree[file.path] = file.content
        }
      }

      const sha = `remote${commits.size}`
      commits.set(sha, tree)
      heads.set(input.branch, sha)
      return { sha, treeSha: `${sha}-tree`, branch: input.branch }
    },
    open: async (input) => {
      if (input.existing?.kind === 'pull_request') {
        const number = input.existing.number
        calls.push(`update #${number} -> ${input.base}`)
        const pull = pulls.get(number)!
        pulls.set(number, { ...pull, base: input.base, title: input.title ?? pull.title })

        return { ...input.existing }
      }

      const number = pulls.size + 1

      calls.push(
        input.openAsUserId === undefined || input.openAsUserId === null
          ? `create #${number} ${input.branch} -> ${input.base}`
          : `create #${number} ${input.branch} -> ${input.base} as ${input.openAsUserId}`,
      )

      pulls.set(number, { head: input.branch, base: input.base, title: input.title ?? '' })

      return {
        kind: 'pull_request',
        number,
        url: `https://github.com/acme/glue/pull/${number}`,
        draft: true,
      }
    },
    stack: async (input) => {
      const numbers = input.reviews.flatMap((review) =>
        review.kind === 'pull_request' ? [review.number] : [],
      )

      if (input.existing === null) {
        calls.push(`stack ${numbers.join(',')}`)
        stacks.push({ number: stacks.length + 1, pulls: [...numbers] })
        return { number: stacks.length, url: `stack/${stacks.length}` }
      }

      calls.push(`stack ${input.existing.number} += ${numbers.join(',')}`)
      stacks[input.existing.number - 1]!.pulls.push(...numbers)
      return input.existing
    },
  }

  return {
    github,
    calls,
    stacks,
    /** Puts a commit on the default branch that no session made. */
    land: (sha: string, tree: Tree) => {
      commits.set(sha, tree)
    },
    pullBase: (number: number) => pulls.get(number)?.base,
    pullTitle: (number: number) => pulls.get(number)?.title,
    headTree: (branch: string) => commits.get(heads.get(branch) ?? ''),
  }
}

/** The pull request number a published layer was reviewed in. */
function numberOf(layer: PublishedLayerResult): number | null {
  return layer.review.kind === 'pull_request' ? layer.review.number : null
}

describe('mirrorRepoStack', () => {
  let fixture: StackGitFixture | null = null

  afterEach(() => {
    fixture?.cleanup()
    fixture = null
  })

  const setup = () => {
    const current = createStackGitFixture()
    fixture = current
    const { ops, runId, baseSha } = current
    const git = (command: string) => current.git(command)

    const write = (path: string, content: string) => {
      current.write(path, content)
    }

    const remote = fakeGitHub(baseSha, { 'README.md': 'base\n' })
    let stacks: SessionStacks = {}

    const publish = async (input: Partial<MirrorInput> = {}) => {
      const result = await mirrorRepoStack(
        remote.github,
        ops,
        runId,
        repo,
        { title: 'Change', body: '', draft: true, stackId: null, layer: null, ...input },
        stacks,
      )

      stacks = { ...stacks, [stackKey(repo.id, result.stackId)]: result.stack }
      return result
    }

    const localTree = (branch: string): Tree =>
      Object.fromEntries(
        git(`git ls-tree -r --name-only ${branch}`)
          .split('\n')
          .map((path) => [path, `${git(`git show ${branch}:${path}`)}\n`]),
      )

    return { ops, runId, git, write, ...remote, publish, localTree, stacks: () => stacks }
  }

  test('publishes a stack and a standalone PR from one session', async () => {
    const { ops, runId, write, publish, calls, pullBase, headTree, localTree, stacks } = setup()

    write('a.txt', 'a\n')
    const first = await publish()

    await ops.newLayer(runId, repo.dir, 'main')
    write('b.txt', 'b\n')
    const second = await publish()

    expect(first.stackId).toBe(1)
    expect(second.stackId).toBe(1)

    expect(second.layers.map((layer) => [layer.layer, numberOf(layer), layer.outcome])).toEqual([
      [1, 1, 'unchanged'],
      [2, 2, 'opened'],
    ])

    await ops.newStack(runId, repo.dir, 'main')
    write('c.txt', 'c\n')
    const standalone = await publish({ stackId: 2, layer: 1 })

    expect(standalone.stackId).toBe(2)

    expect(standalone.layers.map((layer) => [layer.layer, numberOf(layer), layer.outcome])).toEqual(
      [[1, 3, 'opened']],
    )

    expect(pullBase(1)).toBe('main')
    expect(pullBase(2)).toBe('shuttle/session_1/glue')
    expect(pullBase(3)).toBe('main')

    for (const branch of [
      'shuttle/session_1/glue',
      'shuttle/session_1-stack/glue/2',
      'shuttle/session_1-stack2/glue/1',
    ]) {
      expect(headTree(branch)).toEqual(localTree(branch))
    }

    expect(headTree('shuttle/session_1-stack2/glue/1')).toEqual({
      'README.md': 'base\n',
      'c.txt': 'c\n',
    })

    expect(calls.filter((call) => call.startsWith('stack'))).toEqual(['stack 1,2'])
    expect(Object.keys(stacks()).toSorted()).toEqual(['r1', 'r1#2'])
    expect(stacks()['r1']!.native).toEqual({ number: 1, url: 'stack/1' })
    expect(stacks()['r1#2']!.native).toBeNull()
  })

  test('editing a lower layer republishes it and cascades onto the new remote commit', async () => {
    const { ops, runId, write, publish, calls, headTree, localTree } = setup()

    write('a.txt', 'a\n')
    await publish()
    await ops.newLayer(runId, repo.dir, 'main')
    write('b.txt', 'b\n')
    await publish()
    await ops.newStack(runId, repo.dir, 'main')
    write('c.txt', 'c\n')
    await publish()

    calls.length = 0
    await ops.checkoutLayer(runId, repo.dir, { stack: 1, layer: 1 }, 'main')
    write('a.txt', 'a fixed\n')
    const result = await publish({ stackId: 1, layer: 1 })

    expect(result.layers.map((layer) => [layer.layer, layer.outcome])).toEqual([
      [1, 'updated'],
      [2, 'updated'],
    ])

    expect(result.layers[1]!.baseSha).toBe(result.layers[0]!.headSha)

    expect(headTree('shuttle/session_1-stack/glue/2')).toEqual(
      localTree('shuttle/session_1-stack/glue/2'),
    )

    expect(headTree('shuttle/session_1-stack/glue/2')?.['a.txt']).toBe('a fixed\n')
    expect(calls.some((call) => call.includes('stack2'))).toBe(false)
  })

  test('the stamped stack is published even after the worktree moved to another stack', async () => {
    const { ops, runId, write, publish, pullBase } = setup()

    write('a.txt', 'a\n')
    await ops.newStack(runId, repo.dir, 'main')
    write('c.txt', 'c\n')

    const result = await publish({ stackId: 1, layer: 1 })

    expect(result.stackId).toBe(1)
    expect(result.layers.map((layer) => layer.branch)).toEqual(['shuttle/session_1/glue'])
    expect(pullBase(1)).toBe('main')
  })

  test('an unchanged stack makes no GitHub calls', async () => {
    const { write, publish, calls } = setup()

    write('a.txt', 'a\n')
    await publish()
    calls.length = 0

    const again = await publish()

    expect(again.layers.map((layer) => layer.outcome)).toEqual(['unchanged'])
    expect(calls).toEqual([])
  })

  // Both changed the same line and the session's was kept, so the files are the very ones it had
  // published. Left where it was, its branch still conflicted with what it had been merged with.
  test('a change merged with what landed is published again, though its files are the same', async () => {
    const { ops, runId, write, publish, land, git: run, calls } = setup()

    write('README.md', 'ours\n')
    await publish()

    run('git checkout -q main')
    write('README.md', 'theirs\n')
    run('git commit -q -am theirs && git update-ref refs/remotes/origin/main main')
    const landed = run('git rev-parse main')
    land(landed, { 'README.md': 'theirs\n' })
    run(`git checkout -q shuttle/${runId}/${repo.dir}`)

    // Landed, and not merged into the session's work yet: nothing of it changed.
    expect((await publish()).layers.map(({ outcome }) => outcome)).toEqual(['unchanged'])

    run('git merge -q -X ours -m merged main')
    calls.length = 0

    const merged = await publish()

    expect(merged.layers.map(({ outcome, baseSha }) => [outcome, baseSha])).toEqual([
      ['updated', landed],
    ])

    expect(calls[0]).toBe(`commit shuttle/${runId}/${repo.dir}`)
    expect((await publish()).layers.map(({ outcome }) => outcome)).toEqual(['unchanged'])
    expect((await ops.stackStatus(runId, repo.dir, 'main')).pending).toBe(false)
  })

  test('a pull request is opened as the person who chose to open it, and its commit is not theirs', async () => {
    const { write, publish, calls } = setup()

    write('a.txt', 'a\n')
    await publish({ openAsUserId: 'user_1' })

    expect(calls.filter((call) => !call.startsWith('stack '))).toEqual([
      'commit shuttle/session_1/glue',
      'create #1 shuttle/session_1/glue -> main as user_1',
    ])
  })

  test('with nobody to open it as, the pull request is opened by the host itself', async () => {
    const { write, publish, calls } = setup()

    write('a.txt', 'a\n')
    await publish()

    expect(calls).toContain('create #1 shuttle/session_1/glue -> main')
  })

  test('publishing a stack that does not exist fails clearly', async () => {
    const { publish } = setup()

    let message = ''

    try {
      await publish({ stackId: 4 })
    } catch (error) {
      message = error instanceof Error ? error.message : ''
    }

    expect(message).toContain('Stack 4 does not exist in acme/glue')
  })

  test("a host's change prefix names every published branch: <prefix>-<layer>, and <prefix>-<stack>-<layer> after the first stack", async () => {
    const { ops, runId, write, publish, pullBase, headTree, localTree } = setup()
    const changePrefix = 'changes/t1-s1'

    write('a.txt', 'a\n')
    const first = await publish({ changePrefix })
    await ops.newLayer(runId, repo.dir, 'main')
    write('b.txt', 'b\n')
    const second = await publish({ changePrefix })
    await ops.newStack(runId, repo.dir, 'main')
    write('c.txt', 'c\n')
    const standalone = await publish({ changePrefix, stackId: 2, layer: 1 })

    expect(first.layers.map((layer) => layer.branch)).toEqual(['changes/t1-s1-1'])

    expect(second.layers.map((layer) => layer.branch)).toEqual([
      'changes/t1-s1-1',
      'changes/t1-s1-2',
    ])

    expect(standalone.layers.map((layer) => layer.branch)).toEqual(['changes/t1-s1-2-1'])

    // Each review is based on the published branch below it, not a local one.
    expect(pullBase(2)).toBe('changes/t1-s1-1')
    expect(pullBase(3)).toBe('main')

    // The published commits still hold exactly the local layers.
    expect(headTree('changes/t1-s1-2')).toEqual(localTree('shuttle/session_1-stack/glue/2'))
    expect(headTree('changes/t1-s1-2-1')).toEqual(localTree('shuttle/session_1-stack2/glue/1'))
  })
})

describe('mirrorRepoStack on a repository that lives in its store', () => {
  let fixture: StackGitFixture | null = null

  afterEach(() => {
    fixture?.cleanup()
    fixture = null
  })

  test('publishes each layer as a branch whose commit holds the local layer, based on the one below', async () => {
    const current = createStackGitFixture()
    fixture = current
    const { ops, runId, baseSha } = current

    const site: RepoRef = {
      ...repo,
      id: 'r9',
      label: 'Site',
      origin: { kind: 'store' },
      store: { repoName: 'acme/glue' },
    }

    const store = codeStorageFake({
      repoName: 'acme/glue',
      baseSha,
      baseTree: { 'README.md': 'base\n' },
    })

    const host = storeChangeHost(codeStorageStore(store.tokens, { connect: () => store.client }))

    const input = {
      title: 'Change',
      body: '',
      draft: true,
      stackId: null,
      layer: null,
      changePrefix: 'changes/t1-s1',
    }

    current.write('a.txt', 'a\n')
    const first = await mirrorRepoStack(host, ops, runId, site, input, {})
    await ops.newLayer(runId, site.dir, 'main')
    current.write('b.txt', 'b\n')

    const second = await mirrorRepoStack(host, ops, runId, site, input, {
      [stackKey(site.id, 1)]: first.stack,
    })

    expect(second.layers.map((layer) => [layer.branch, layer.review, layer.outcome])).toEqual([
      ['changes/t1-s1-1', { kind: 'branch' }, 'unchanged'],
      ['changes/t1-s1-2', { kind: 'branch' }, 'opened'],
    ])

    const [bottom, top] = second.layers

    expect(bottom?.baseSha).toBe(baseSha)
    expect(top?.baseSha).toBe(bottom?.headSha)
    expect(store.parentOf(top?.headSha ?? '')).toBe(bottom?.headSha ?? null)

    expect(store.treeOf(top?.headSha ?? '')).toEqual({
      'README.md': 'base\n',
      'a.txt': 'a\n',
      'b.txt': 'b\n',
    })

    expect(second.stack.native).toBeNull()

    expect(second.stack.layers.map((layer) => layer.baseSha)).toEqual([
      baseSha,
      bottom?.headSha ?? '',
    ])
  })
})
