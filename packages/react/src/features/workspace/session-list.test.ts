import { expect, test } from 'bun:test'

import { sessionList, sessionPreview } from './session-list'
import { emptyWorkspaceTree, type WorkspaceSession, type WorkspaceTree } from './workspace'

const sessions: WorkspaceSession[] = Array.from({ length: 8 }, (_, index) => ({
  runId: `s${index}`,
  folderId: 'f1',
  title: `Task ${index}`,
  goal: `Build task ${index}`,
  status: 'running',
  activity: index === 7 ? 'needs_input' : 'idle',
  createdAt: index,
  updatedAt: 100 - index,
  archived: index === 6,
}))

const tree: WorkspaceTree = {
  ...emptyWorkspaceTree,
  folderOrder: ['f1'],
  folders: { f1: { folderId: 'f1', name: 'Shuttle', repos: [], archived: false, createdAt: 1 } },
  sessions: Object.fromEntries(sessions.map((session) => [session.runId, session])),
}

const options = {
  query: '',
  filter: 'all',
  includeArchived: false,
  snapshot: { baselineAt: 0, seen: {} },
} as const

test('search reaches beyond the preview and matches words across folder and session', () => {
  expect(
    sessionList(tree, { ...options, query: 'shuttle task 7' })[0]?.sessions.map((s) => s.runId),
  ).toEqual(['s7'])

  expect(sessionList(tree, { ...options, query: 'absent' })).toEqual([])
})

test('a matching empty folder stays reachable until an activity filter is applied', () => {
  const empty = { ...tree, sessions: {} }
  expect(sessionList(empty, { ...options, query: 'shuttle' })[0]?.folder.folderId).toBe('f1')
  expect(sessionList(empty, { ...options, query: 'shuttle', filter: 'working' })).toEqual([])
})

test('filters attention and respects the archive preference', () => {
  expect(
    sessionList(tree, { ...options, filter: 'attention' })[0]?.sessions.map((s) => s.runId),
  ).toEqual(['s7'])

  expect(sessionList(tree, { ...options, query: 'task 6' })).toEqual([])

  expect(
    sessionList(tree, { ...options, query: 'task 6', includeArchived: true })[0]?.sessions.map(
      (s) => s.runId,
    ),
  ).toEqual(['s6'])
})

test('the active session stays in the preview and nothing is duplicated or reordered', () => {
  expect(sessionPreview(sessions, 's7', 5).map((s) => s.runId)).toEqual([
    's0',
    's1',
    's2',
    's3',
    's7',
  ])

  expect(sessionPreview(sessions, 's2', 5).map((s) => s.runId)).toEqual([
    's0',
    's1',
    's2',
    's3',
    's4',
  ])
})
