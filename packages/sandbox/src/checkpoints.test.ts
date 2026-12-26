import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CheckpointAction } from '@shuttle/api'

import { checkpointResult, checkpointScript } from './checkpoints'

const root = mkdtempSync(join(tmpdir(), 'shuttle-checkpoints-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function fixture() {
  const cwd = mkdtempSync(join(root, 'repo-'))
  const write = (file: string, data: string) => writeFileSync(join(cwd, file), data)
  const read = (file: string) => readFileSync(join(cwd, file), 'utf8')

  function sh(script: string) {
    const result = Bun.spawnSync(['bash', '-ec', script], {
      cwd,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root },
    })

    if (result.exitCode !== 0) {
      throw new Error(result.stderr.toString())
    }

    return result.stdout.toString().trimEnd()
  }

  sh('git init -q && git config user.name Test && git config user.email test@localhost')
  write('a', 'original')
  write('.gitignore', 'ignored\nforced\n')
  sh("git add . && git commit -qm 'chore: initialize test repository'")

  const run = (action: CheckpointAction, scope = 'one') =>
    checkpointResult(sh(checkpointScript(scope, action, join(root, 'source.zip'))))

  return { run, sh, write, read, cwd }
}

test('checkpoints include working files and restore through a recovery copy without touching staging or HEAD', () => {
  const { run, sh, read, write, cwd } = fixture()
  const head = sh('git rev-parse HEAD')
  write('a', 'staged')
  sh('git add a')
  write('forced', 'kept')
  sh('git add -f forced')
  write('a', 'first')
  write('new', 'new')
  write('ignored', 'personal')
  sh('mkdir node_modules && touch node_modules/dependency')
  const name = "a user's checkpoint $(touch surprise)"
  const saved = run({ kind: 'create', name }).items[0]

  if (!saved) {
    throw new Error('No checkpoint')
  }

  expect(saved.name).toBe(name)
  expect(existsSync(join(cwd, 'surprise'))).toBe(false)
  expect(sh('git ls-tree --name-only ' + saved.id)).toBe('.gitignore\na\nforced\nnew')
  expect(run({ kind: 'list' }, 'two').items).toHaveLength(0)
  expect(() => run({ kind: 'restore', id: saved.id }, 'two')).toThrow('unavailable')
  expect(() => run({ kind: 'restore', id: head })).toThrow('unavailable')
  write('a', 'second')
  sh('mv new later')
  const { items } = run({ kind: 'restore', id: saved.id })
  expect(read('a')).toBe('first')
  expect(read('new')).toBe('new')
  expect(existsSync(join(cwd, 'later'))).toBe(false)
  expect(read('ignored')).toBe('personal')
  expect(sh('git show :a')).toBe('staged')
  expect(sh('git rev-parse HEAD')).toBe(head)
  const recovery = items.find((item) => item.id !== saved.id)

  if (!recovery) {
    throw new Error('No recovery checkpoint')
  }

  expect(sh('git show ' + recovery.id + ':a')).toBe('second')
  run({ kind: 'restore', id: recovery.id })
  expect(read('a')).toBe('second')
  expect(read('later')).toBe('new')
  const fork = run({ kind: 'fork', id: saved.id })
  expect(sh('git rev-parse ' + fork.branch)).toBe(saved.id)
  expect(read('a')).toBe('second')
  run({ kind: 'download', id: saved.id })
  expect(readFileSync(join(root, 'source.zip')).subarray(0, 2).toString()).toBe('PK')
})

test('restore refuses to overwrite an ignored file that would not be in the recovery copy', () => {
  const { run, write, read } = fixture()
  write('private', 'first')
  const saved = run({ kind: 'create', name: 'first' }).items[0]

  if (!saved) {
    throw new Error('No checkpoint')
  }

  write('.gitignore', 'private\n')
  write('private', 'keep me')
  expect(() => run({ kind: 'restore', id: saved.id })).toThrow()
  expect(read('private')).toBe('keep me')
  expect(run({ kind: 'list' }).items).toHaveLength(2)
})

test('rejects truncated responses', () => {
  expect(() => checkpointResult('')).toThrow('incomplete')
})
