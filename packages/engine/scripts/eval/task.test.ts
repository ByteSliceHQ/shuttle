import { describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { isSeeded, loadTasks, TaskSetError } from './task'

async function taskSet(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'shuttle-eval-'))

  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }

  return root
}

const minimal = JSON.stringify({ goal: 'Do it.', checks: [{ exists: 'done.txt' }] })

describe('the tasks that ship', () => {
  test('load, and cover the kinds of work an eval should', async () => {
    const tasks = await loadTasks(join(import.meta.dir, 'tasks'))

    expect(tasks.map((task) => task.id)).toEqual([
      'ambiguous-instruction',
      'feature-hidden-test',
      'fix-failing-test',
      'greenfield',
      'mid-session-correction',
      'question-no-edit',
      'refactor-keep-green',
    ])

    const named = (id: string) => tasks.find((task) => task.id === id)

    expect(named('mid-session-correction')?.messages).toEqual([
      {
        afterMs: 20_000,
        text: 'Change of plan: put farewell in its own file, src/farewell.js, and leave src/greetings.js exactly as it was.',
      },
    ])

    expect(named('ambiguous-instruction')?.whenAsked).toStartWith('The page size limit')
    expect(named('question-no-edit')?.checks).toContainEqual({ untouched: true })

    expect(Object.keys(named('feature-hidden-test')?.hidden ?? {})).toEqual([
      'checks/discount.test.js',
    ])

    // The one task that starts on its goal: it has nothing to start from.
    expect(tasks.filter((task) => !isSeeded(task)).map((task) => task.id)).toEqual(['greenfield'])

    for (const task of tasks) {
      expect(task.timeLimitMs).toBeLessThanOrEqual(15 * 60_000)
      expect(task.folder).toBeNull()
    }
  })
})

describe('a task set of a host’s own', () => {
  test('is a directory of task directories, each with its files beside it', async () => {
    const root = await taskSet({
      'b-second/task.json': JSON.stringify({
        goal: '  Fix the parser.  ',
        timeLimitMinutes: 2,
        messages: [
          { afterSeconds: 90, text: 'later' },
          { afterSeconds: 5, text: 'sooner' },
        ],
        checks: [{ run: 'make test', timeoutSeconds: 30 }, { pullRequest: true }],
        files: { 'inline.txt': 'from the task file\n' },
      }),
      'b-second/files/src/parser.js': 'export {}\n',
      'b-second/files/inline.txt': 'from the directory\n',
      'b-second/hidden/checks/parser.test.js': 'ok\n',
      'b-second/solution/src/parser.js': 'export const parse = 1\n',
      'a-first.json': minimal,
      'README.md': 'Not a task.\n',
      'notes/readme.txt': 'Not a task either.\n',
    })

    const tasks = await loadTasks(root)

    expect(tasks.map((task) => task.id)).toEqual(['a-first', 'b-second'])

    expect(tasks[1]).toEqual({
      id: 'b-second',
      goal: 'Fix the parser.',
      timeLimitMs: 120_000,
      messages: [
        { afterMs: 5000, text: 'sooner' },
        { afterMs: 90_000, text: 'later' },
      ],
      whenAsked: null,
      checks: [{ run: 'make test', timeoutSeconds: 30 }, { pullRequest: true }],
      folder: null,
      files: { 'src/parser.js': 'export {}\n', 'inline.txt': 'from the task file\n' },
      hidden: { 'checks/parser.test.js': 'ok\n' },
      solution: { 'src/parser.js': 'export const parse = 1\n' },
    })
  })

  test('can be one task: its directory, or its file', async () => {
    const root = await taskSet({ 'only/task.json': minimal, 'single.json': minimal })

    expect((await loadTasks(join(root, 'only'))).map((task) => task.id)).toEqual(['only'])
    expect((await loadTasks(join(root, 'single.json'))).map((task) => task.id)).toEqual(['single'])
  })

  test('can start in a folder that has the repository, and then brings no files', async () => {
    const root = await taskSet({
      'in-folder.json': JSON.stringify({
        goal: 'Fix it.',
        folder: 'Parser',
        checks: [{ run: 'make test' }],
      }),
      'both.json': JSON.stringify({
        goal: 'Fix it.',
        folder: 'Parser',
        files: { 'a.txt': 'a' },
        checks: [{ run: 'make test' }],
      }),
    })

    expect((await loadTasks(join(root, 'in-folder.json')))[0]?.folder).toBe('Parser')

    expect(loadTasks(join(root, 'both.json'))).rejects.toThrow(
      'a task that starts in a folder takes its files from the folder\'s repository, not from "files"',
    )
  })

  test('is refused, by name, when a task cannot be run as written', async () => {
    const root = await taskSet({
      'not-json/task.json': '{',
      'no-checks/task.json': JSON.stringify({ goal: 'Do it.', checks: [] }),
      'how/task.json': JSON.stringify({ goal: 'Do it.', checks: [{ usedTool: 'bash' }] }),
      'escapes/task.json': JSON.stringify({
        goal: 'Do it.',
        checks: [{ exists: '../outside.txt' }],
      }),
      'Bad Name/task.json': minimal,
      'empty/readme.txt': 'nothing here\n',
      'twice/a.json': JSON.stringify({ id: 'same', goal: 'One.', checks: [{ exists: 'a' }] }),
      'twice/b.json': JSON.stringify({ id: 'same', goal: 'Two.', checks: [{ exists: 'b' }] }),
    })

    const refusal = (path: string) => loadTasks(join(root, path))

    expect(refusal('not-json')).rejects.toThrow(TaskSetError)
    expect(refusal('not-json')).rejects.toThrow('task.json is not JSON')
    expect(refusal('no-checks')).rejects.toThrow(TaskSetError)
    // A check names an outcome. There is no way to write one about how the work was done.
    expect(refusal('how')).rejects.toThrow(TaskSetError)
    expect(refusal('escapes')).rejects.toThrow(TaskSetError)
    expect(refusal('Bad Name')).rejects.toThrow('"Bad Name" cannot be a task id')
    expect(refusal('empty')).rejects.toThrow('holds no task')
    expect(refusal('twice')).rejects.toThrow('two tasks in')
    expect(refusal('nowhere')).rejects.toThrow('there is no task set at')
  })
})
