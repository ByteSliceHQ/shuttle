import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { memoryStorage } from '../../testing/replayed-session'
import { comparisonName, comparisonSentence, type Word } from './comparison-words'
import { filesHistory } from './files-history'
import type { WorkspaceRepo } from './sandbox'
import {
  keepOpenFiles,
  readCompare,
  readOpenFiles,
  withClosed,
  withOpened,
} from './workspace-storage'

const NOW = 100_000

function repo(against = 'session', overrides: Partial<WorkspaceRepo> = {}): WorkspaceRepo {
  return {
    name: 'shop',
    fullName: 'acme/shop',
    defaultBranch: 'main',
    files: [],
    changes: [{ path: 'a.ts', status: 'M' }],
    head: { branch: 'limit', sha: 'c2c2c2c2' },
    dirty: true,
    sessionBaseSha: 'b0b0b0b0',
    commits: [
      { sha: 'c2c2c2c2', subject: 'Second', at: 2, branches: ['limit'] },
      { sha: 'c1c1c1c1', subject: 'First', at: 1, branches: [] },
    ],
    comparison: {
      against,
      baseSha: against === 'ref:c1c1c1c1' ? 'c1c1c1c1' : 'b0b0b0b0',
      baseMode: 'merge-base',
      headSha: null,
      error: null,
    },
    ...overrides,
  }
}

const stops = (against: string, live = true) =>
  filesHistory(repo(against), [], { live, now: NOW }).stops

const said = (words: readonly Word[]) => words.map((word) => word.text).join('')

const sentence = (against: string) => said(comparisonSentence(repo(against), undefined))

describe('what a comparison is, in words', () => {
  test('says what is counted, and from where', () => {
    expect(sentence('session')).toBe(
      '1 file changed since the session started from main at b0b0b0b, committed or not.',
    )

    expect(sentence('uncommitted')).toBe(
      '1 file changed since the last commit on limit. None of it is in a commit yet.',
    )

    expect(sentence('ref:c1c1c1c1')).toBe(
      '1 file changed after c1c1c1c “First”, up to the working tree.',
    )

    expect(sentence('ref:other')).toBe(
      '1 file differs between this work and other, counted from where they split at b0b0b0b.',
    )
  })

  test('says a saved copy is one', () => {
    expect(said(comparisonSentence(repo('session', { comparison: undefined }), undefined))).toBe(
      '1 file changed since the session started from main, as last saved.',
    )
  })

  test('keeps a branch apart from the words around it, with its whole name', () => {
    const branch = 'a-very-long-branch-name/with-several-parts/that-does-not-fit-in-a-line-at-all'
    const [, last] = comparisonName(`ref:${branch}`, repo(), [])

    expect(last).toMatchObject({ kind: 'ref', title: branch })
    expect(last?.text.length).toBeLessThan(branch.length)
  })
})

describe('a repository’s history', () => {
  test('goes from where the session started to its work now', () => {
    expect(stops('session').map(({ name, kind, standing }) => [name, kind, standing])).toEqual([
      ['main', 'base', 'start'],
      ['c1c1c1c', 'commit', 'inside'],
      ['c2c2c2c', 'commit', 'inside'],
      ['Uncommitted', 'worktree', 'inside'],
    ])
  })

  test('starts at the commit it is compared with', () => {
    expect(stops('ref:c1c1c1c1').map(({ standing }) => standing)).toEqual([
      'outside',
      'start',
      'inside',
      'inside',
    ])
  })

  test('puts another branch at the start, with the way back to the whole session', () => {
    expect(stops('ref:other')[0]).toMatchObject({ name: 'other', against: 'session' })
  })

  test('has only its start to compare with while the sandbox is asleep', () => {
    expect(stops('session', false).map(({ available }) => available)).toEqual([
      true,
      false,
      false,
      false,
    ])
  })
})

describe('the files left open', () => {
  beforeEach(() => {
    Object.assign(globalThis, { sessionStorage: memoryStorage() })
  })

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'sessionStorage')
  })

  test('come back after a reload, without what is not a file', () => {
    keepOpenFiles('run', { paths: ['a', 'b'], active: 'a' })
    expect(readOpenFiles('run')).toEqual({ paths: ['a', 'b'], active: 'a' })

    sessionStorage.setItem('shuttle:open-files:run', '{"paths":["a",3],"active":"gone"}')
    expect(readOpenFiles('run')).toEqual({ paths: ['a'], active: 'a' })

    sessionStorage.setItem('shuttle:compare:run', 'not json')
    expect(readCompare('run')).toEqual({ against: {}, repo: null })
  })

  test('are twelve at most, and closing one shows its neighbour', () => {
    const many = Array.from({ length: 13 }, (_, index) => `f${index}`)
    const open = many.reduce(withOpened, { paths: [], active: null })

    expect(open.paths).toHaveLength(12)
    expect(open.paths[0]).toBe('f1')

    const three = { paths: ['a', 'b', 'c'], active: 'b' }

    expect(withClosed(three, 'b')).toEqual({ paths: ['a', 'c'], active: 'c' })
    expect(withClosed(three, 'a')).toEqual({ paths: ['b', 'c'], active: 'b' })
    expect(withClosed({ paths: ['a'], active: 'a' }, 'a')).toEqual({ paths: [], active: null })
  })
})
