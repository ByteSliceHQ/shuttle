import { describe, expect, test } from 'bun:test'

import { githubRepo } from '../testing/repos'
import { publishedRepositories, publishQuestion } from './prepare-pr-publish-gate'

describe('publishQuestion', () => {
  test('asks to publish when the layer has no pull request yet', () => {
    const question = publishQuestion(null)

    expect(question.title).toBe('Publish pull requests?')
    expect(question.actions.map((action) => action.id)).toEqual(['draft', 'publish', 'discard'])
  })

  test('asks to update the pull request the layer already has', () => {
    const question = publishQuestion('ByteSliceHQ/demo#13')

    expect(question.title).toBe('Update ByteSliceHQ/demo#13?')
    expect(question.actions.map((action) => action.id)).toEqual(['update', 'discard'])
  })

  test('asks to publish changes without a draft option for store-only repositories', () => {
    const question = publishQuestion(null, { branchOnly: true })

    expect(question.title).toBe('Publish changes?')
    expect(question.actions.map((action) => action.id)).toEqual(['publish', 'discard'])
  })

  test('asks to update an existing store branch when the layer was already published', () => {
    const question = publishQuestion(null, {
      branchOnly: true,
      existingBranch: 'changes/t01-s1-1',
    })

    expect(question.title).toBe('Update changes/t01-s1-1?')
    expect(question.actions.map((action) => action.id)).toEqual(['update', 'discard'])
  })
})

describe('publishedRepositories', () => {
  const shop = githubRepo('acme', 'shop')
  const docs = githubRepo('acme', 'docs')
  const linked = [shop, docs]

  const named = (repo: typeof shop) => ({
    id: repo.id,
    label: repo.label,
    origin: 'github' as const,
  })

  test("is the proposing layer's repository when the proposal names one", () => {
    expect(publishedRepositories(linked, 'shop', ['docs'])).toEqual([named(shop)])
  })

  test('is the repositories the proposal lists, by directory, GitHub name or id', () => {
    expect(publishedRepositories(linked, null, ['docs', 'acme/shop', docs.id])).toEqual([
      named(docs),
      named(shop),
    ])
  })

  test('is every linked repository when the proposal names none', () => {
    expect(publishedRepositories(linked, null, [])).toEqual([named(shop), named(docs)])
  })

  test('leaves out a name the session has no repository for', () => {
    expect(publishedRepositories(linked, 'other', [])).toEqual([])
  })

  test('names a repository that lives in its store by id, label and origin', () => {
    const site = {
      ...shop,
      id: 'r9',
      dir: 'site',
      label: 'Site',
      origin: { kind: 'store' as const },
      store: { repoName: 'org/site' },
    }

    expect(publishedRepositories([site], null, [])).toEqual([
      { id: 'r9', label: 'Site', origin: 'store' },
    ])
  })
})
