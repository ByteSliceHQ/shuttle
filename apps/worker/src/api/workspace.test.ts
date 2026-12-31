import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import {
  FolderSyncReport,
  WorkspaceSnapshotResponse,
  WorkspaceTree,
  type AgentPolicy,
  type SessionTabsState,
} from '@shuttle/api'
import type { FolderSyncReport as SyncReport } from '@shuttle/engine/pulls/folder-sync'
import { offeredTeams } from '@shuttle/engine/team/offered'
import type { Actor, SessionAccess } from '@shuttle/engine/tenancy/access'
import { solo, survey } from '@shuttle/engine/testing/teams'
import { sessionTabs, workspaceTree } from '@shuttle/engine/workspace/module'
import type { EventEnvelope, EventInput, JsonValue } from '@swirls/looms/core'

import type { ShuttleEnv } from '../env'
import { fakeEnv } from '../testing/fake-env'
import { handleApi } from './handler'
import { syncRepoPolicy } from './workspace'

const actor: Actor = {
  userId: 'user1',
  orgId: 'org1',
  role: 'admin',
  name: 'Ada',
  email: 'ada@example.com',
}

/** A repository as a release before `RepoRef` linked it. */
const REPO = {
  installationId: 42,
  owner: 'acme',
  name: 'glue',
  fullName: 'acme/glue',
  defaultBranch: 'main',
  private: false,
}

/** That link read as a `RepoRef`. */
const LINKED = {
  id: 'github-acme--glue',
  dir: 'glue',
  label: 'acme/glue',
  defaultBranch: 'main',
  private: false,
  origin: { kind: 'github', owner: 'acme', name: 'glue', repositoryId: null, installationId: 42 },
  store: null,
  hostRef: null,
}

function event(
  type: string,
  payload: JsonValue,
  ts: number,
  idempotencyKey?: string,
): EventEnvelope {
  const envelope: EventEnvelope = {
    type,
    payload,
    runId: 'o-org1-shuttle-workspace',
    seq: 1,
    id: `e-${ts}`,
    ts,
    threadId: null,
    origin: { type: 'system' },
  }

  if (idempotencyKey !== undefined && idempotencyKey !== '') {
    envelope.idempotencyKey = idempotencyKey
  }

  return envelope
}

/** A workspace with a folder, a linked repo, a session that has worked and settled, and tabs. */
const EVENTS = [
  event('workspace.folder.created', { folderId: 'f1', name: 'Shuttle', createdAt: 1_000 }, 1_000),
  event('workspace.folder.auto_review.set', { folderId: 'f1', autoReview: 'others' }, 1_100),
  event(
    'workspace.github.connected',
    { installationId: 42, account: { login: 'acme', type: 'Organization', avatarUrl: '' } },
    1_200,
  ),
  event('workspace.repo.linked', { folderId: 'f1', repo: REPO }, 1_300),
  event(
    'workspace.session.requested',
    { runId: 'o-org1-s1', folderId: 'f1', goal: 'Ship the sidebar', ownerId: 'user1' },
    2_000,
  ),
  event(
    'workspace.session.requested',
    { runId: 'o-org1-s2', folderId: 'f1', goal: 'By Shuttle' },
    2_100,
  ),
  event('workspace.session.launched', { runId: 'o-org1-s1' }, 3_000),
  event('workspace.session.shared', { runId: 'o-org1-s1', memberIds: ['user2'] }, 3_500),
  event(
    'workspace.session.activity',
    { runId: 'o-org1-s1', activity: 'idle', at: 4_000, seq: 12 },
    4_000,
  ),
  event(
    'workspace.session.listed',
    {
      runId: 'o-org1-s3',
      folderId: 'f1',
      goal: 'Shared with me',
      title: 'Shared',
      status: 'completed',
      activity: 'needs_input',
      createdAt: 500,
      updatedAt: 900,
      archived: true,
      ownerId: null,
      memberIds: ['user1'],
    },
    4_500,
  ),
  event(
    'workspace.tab.opened',
    { runId: 'o-org1-s1', tabId: 't1', kind: 'file', title: 'app.js', target: 'app.js', at: 5_000 },
    5_000,
  ),
  event(
    'workspace.tab.opened',
    { runId: 'o-org1-s1', tabId: 't2', kind: 'terminal', title: 'Terminal', target: '', at: 5_100 },
    5_100,
  ),
  event('workspace.tab.reordered', { runId: 'o-org1-s1', tabIds: ['t2', 't1'] }, 5_200),
]

const tree = EVENTS.reduce(
  // SAFETY: the fixture events above are written to the payload shapes `workspaceTree` folds, and
  // the expectations below would fail if one did not match.
  (state, item) => workspaceTree.reduce(state, item as never),
  workspaceTree.initialState,
)

const tabs = EVENTS.reduce(
  // SAFETY: as above, the fixture events carry the payload shapes `sessionTabs` folds.
  (state, item) => sessionTabs.reduce(state, item as never),
  sessionTabs.initialState,
)

/** A workspace run that answers with the projections given and records what it is signalled. */
function fakeRuns(projections: {
  readonly workspaceTree?: WorkspaceTree
  readonly sessionTabs?: SessionTabsState
}) {
  const signals: { runId: string; events: readonly EventInput[] }[] = []
  const access: Record<string, SessionAccess> = {}
  const policies: Record<string, AgentPolicy> = {}
  const harnesses: Record<string, string> = {}

  const stub = (runId: string) => ({
    fetch: async (request: Request) => {
      const name = new URL(request.url).pathname.split('/').at(-1) ?? ''

      const value =
        name === 'workspaceTree'
          ? projections.workspaceTree
          : name === 'sessionTabs'
            ? projections.sessionTabs
            : undefined

      return value === undefined
        ? new Response('not found', { status: 404 })
        : Response.json({ value })
    },
    getStreamTail: async () => 7,
    getRun: async () => ({ startIdentity: 'started' }),
    launch: async () => {},
    signal: async (events: readonly EventInput[]) => {
      signals.push({ runId, events })

      return {}
    },
    setHarness: async (value: string) => {
      harnesses[runId] = value
    },
    initializeAgentPolicy: async (value: AgentPolicy) => {
      policies[runId] = value
    },
    setAccess: async (value: SessionAccess) => {
      access[runId] = value

      return value
    },
    getSessionActivitySnapshot: async () => null,
  })

  const env = fakeEnv({
    // SAFETY: the routes under test only call `getByName` on the binding, and the fake answers it.
    LOOMS_RUN: { getByName: stub } as never,
  })

  return { env, signals, access, policies, harnesses }
}

function call(env: ShuttleEnv, path: string, init?: RequestInit): Promise<Response | null> {
  return handleApi({
    env,
    actor,
    request: new Request(`https://worker.example.com${path}`, init),
  })
}

async function started(response: Response | null): Promise<{ runId: string }> {
  return z.object({ runId: z.string() }).parse(await response?.json())
}

function send(env: ShuttleEnv, method: string, path: string, body: JsonValue) {
  return call(env, path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('workspace output schemas', () => {
  test('a tree and tabs folded from events pass through unchanged', () => {
    const snapshot = { runId: 'o-org1-shuttle-workspace', tail: 13, tree, tabs }

    expect(tree.sessions['o-org1-s1']?.lastCompletedAt).toBe(4_000)
    expect(tabs['o-org1-s1']?.order).toEqual(['t2', 't1'])

    expect(WorkspaceSnapshotResponse.parse({ ...snapshot, personal: snapshot })).toEqual({
      ...snapshot,
      personal: snapshot,
    })
  })

  test('a workspace that could not be read is a snapshot with nothing in it', () => {
    const empty = { runId: 'r', tail: 0, tree: null, tabs: null }

    expect(WorkspaceSnapshotResponse.parse({ ...empty, personal: empty })).toEqual({
      ...empty,
      personal: empty,
    })
  })

  test('records from before a field existed, or with fields since dropped, are still accepted', () => {
    const older = {
      folderOrder: ['f1'],
      folders: {
        f1: { folderId: 'f1', name: 'Old', createdAt: 1, archived: false, repos: [REPO] },
      },
      sessions: {
        s1: {
          runId: 's1',
          folderId: 'f1',
          title: 'Old session',
          goal: 'Old session',
          status: 'paused',
          activity: 'thinking',
          createdAt: 1,
          updatedAt: 2,
          archived: false,
          sandboxName: 'folder:f1',
        },
      },
      installations: {},
    }

    const parsed = WorkspaceTree.parse(older)

    expect(parsed.folders.f1?.autoReview).toBeUndefined()

    expect(parsed.sessions.s1).toEqual({
      runId: 's1',
      folderId: 'f1',
      title: 'Old session',
      goal: 'Old session',
      status: 'paused',
      activity: 'thinking',
      createdAt: 1,
      updatedAt: 2,
      archived: false,
    })
  })

  test('a folder sync report passes through unchanged', () => {
    const report: SyncReport = {
      folderId: 'f1',
      upserted: 3,
      repos: [
        {
          fullName: 'acme/glue',
          status: 'ok',
          open: 4,
          synced: 3,
          checksHidden: false,
          message: null,
        },
        {
          fullName: 'acme/api',
          status: 'forbidden',
          open: 0,
          synced: 0,
          checksHidden: false,
          message: 'The GitHub App cannot read pull requests in this repository.',
        },
      ],
      installations: [
        {
          installationId: 42,
          account: 'acme',
          missingPermissions: ['Checks'],
          settingsUrl: 'https://github.com/organizations/acme/settings/installations/42',
        },
      ],
    }

    expect(FolderSyncReport.parse(report)).toEqual(report)
  })
})

describe('workspace routes', () => {
  test('GET /workspace answers with both workspaces as their runs project them', async () => {
    const { env } = fakeRuns({ workspaceTree: tree, sessionTabs: tabs })
    const response = await call(env, '/workspace')

    expect(response?.status).toBe(200)

    const plainTree: unknown = JSON.parse(JSON.stringify(tree))
    const snapshot = { tail: 7, tree: plainTree, tabs }

    expect(await response?.json()).toEqual({
      ...snapshot,
      runId: 'o-org1-shuttle-workspace',
      personal: { ...snapshot, runId: 'o-org1-member-user1-shuttle-workspace' },
    })
  })

  test('GET /workspace answers nulls for a workspace whose projections cannot be read', async () => {
    const { env } = fakeRuns({})
    const response = await call(env, '/workspace')

    expect(response?.status).toBe(200)

    expect(await response?.json()).toMatchObject({
      tree: null,
      tabs: null,
      personal: { tree: null },
    })
  })

  test('POST /workspace/sessions requests a private session with the folder’s repos', async () => {
    const { env, signals, access } = fakeRuns({ workspaceTree: tree })

    const response = await send(env, 'POST', '/workspace/sessions', {
      folderId: 'f1',
      goal: '  Fix the build  ',
    })

    expect(response?.status).toBe(200)

    const { runId } = await started(response)

    expect(runId).toStartWith('o-org1-session_')
    expect(access[runId]).toEqual({ ownerId: 'user1', memberIds: [], visibility: 'private' })
    expect(signals).toHaveLength(1)
    expect(signals[0]?.runId).toBe('o-org1-member-user1-shuttle-workspace')

    expect(signals[0]?.events[0]).toMatchObject({
      payload: { runId, folderId: 'f1', goal: 'Fix the build', ownerId: 'user1', repos: [LINKED] },
    })
  })

  test('a plan-first session launches with its restricted tools before the first agent turn', async () => {
    const { env, policies, harnesses, signals } = fakeRuns({ workspaceTree: tree })
    const initialPolicy = { mode: 'plan', workerTurns: null } as const

    const response = await send(env, 'POST', '/workspace/sessions', {
      folderId: 'f1',
      goal: 'Map the app',
      initialPolicy,
    })

    const { runId } = await started(response)
    expect(policies[runId]).toEqual(initialPolicy)
    expect(harnesses[runId]).toBe('shuttle')
    expect(signals).toHaveLength(1)
  })

  test('POST /workspace/sessions refuses a missing goal and a malformed device id', async () => {
    const { env, signals } = fakeRuns({ workspaceTree: tree })

    const noGoal = await send(env, 'POST', '/workspace/sessions', { folderId: 'f1', goal: '  ' })

    expect(noGoal?.status).toBe(400)

    const badDevice = await send(env, 'POST', '/workspace/sessions', {
      folderId: 'f1',
      goal: 'Fix the build',
      deviceId: 'no',
    })

    expect(badDevice?.status).toBe(400)
    expect(await badDevice?.json()).toMatchObject({ error: 'Invalid device id' })
    expect(signals).toHaveLength(0)
  })

  test('DELETE /workspace/folders/{folderId}/repos reads the repository from the body', async () => {
    const { env, signals } = fakeRuns({ workspaceTree: tree })

    const response = await send(env, 'DELETE', '/workspace/folders/f1/repos', {
      repoId: 'github-acme--glue',
    })

    expect(response?.status).toBe(200)

    expect(await response?.json()).toEqual({
      folderId: 'f1',
      repoId: 'github-acme--glue',
      unlinked: true,
    })

    // The repository's review policy without this folder in it, then the unlink itself.
    expect(signals.map((item) => item.runId)).toEqual([
      'o-org1-shuttle-pulls',
      'o-org1-shuttle-workspace',
    ])

    expect(signals[0]?.events[0]).toMatchObject({ payload: { folders: [] } })

    expect(signals[1]?.events[0]).toMatchObject({
      payload: { folderId: 'f1', repoId: 'github-acme--glue' },
    })
  })

  // Each of these used to take folders it could not read for no folders at all.
  test.each([
    ['starting a session', 'POST', '/workspace/sessions', { folderId: 'f1', goal: 'Go' }],
    ['syncing a folder', 'POST', '/workspace/folders/f1/pulls/sync', {}],
    [
      'unlinking a repository',
      'DELETE',
      '/workspace/folders/f1/repos',
      { repoId: 'github-acme--glue' },
    ],
    [
      'reviewing a pull request',
      'POST',
      '/workspace/folders/f1/pulls/acme%2Fglue/7/review',
      { headSha: 'aaa', baseSha: 'bbb' },
    ],
  ])('%s is refused when the folders cannot be read', async (_what, method, path, body) => {
    const { env, signals } = fakeRuns({})
    const response = await send(env, method, path, body)

    expect(response?.status).toBe(503)
    expect(signals).toEqual([])
  })

  test('a review policy is not written from folders that could not be read', async () => {
    const { env, signals } = fakeRuns({})

    const wrote = await syncRepoPolicy(env, 'org1', 'acme/glue', 1).then(
      () => 'written',
      (cause: unknown) => String(cause),
    )

    expect(wrote).toContain("could not read the workspace's folders")
    expect(signals).toEqual([])
  })

  test('a pull sync with no body names the folder in its path', async () => {
    const { env } = fakeRuns({ workspaceTree: tree })
    const response = await call(env, '/workspace/folders/nope/pulls/sync', { method: 'POST' })

    expect(response?.status).toBe(404)
    expect(await response?.json()).toMatchObject({ error: 'folder not found' })
  })

  test('a repository name is one path segment with its slash encoded', async () => {
    const { env } = fakeRuns({ workspaceTree: tree })

    const unlinked = await call(
      env,
      `/workspace/folders/f1/pulls/${encodeURIComponent('acme/other')}/8/threads/sync`,
      { method: 'POST' },
    )

    expect(unlinked?.status).toBe(404)

    expect(await unlinked?.json()).toMatchObject({
      error: 'repository is not linked to this folder',
    })

    const notANumber = await call(
      env,
      `/workspace/folders/f1/pulls/${encodeURIComponent('acme/glue')}/eight/threads/sync`,
      { method: 'POST' },
    )

    expect(notANumber?.status).toBe(400)
  })

  test('POST …/review starts a private review session linked to the pull request', async () => {
    const { env, signals, access } = fakeRuns({ workspaceTree: tree })
    const path = `/workspace/folders/f1/pulls/${encodeURIComponent('acme/glue')}/8/review`

    expect((await send(env, 'POST', path, { baseSha: 'bbb' }))?.status).toBe(400)

    const response = await send(env, 'POST', path, { headSha: 'aaa', baseSha: 'bbb' })

    expect(response?.status).toBe(200)

    const { runId } = await started(response)

    expect(access[runId]).toEqual({ ownerId: 'user1', memberIds: [], visibility: 'private' })

    expect(signals.map((item) => item.runId)).toEqual([
      'o-org1-member-user1-shuttle-workspace',
      'o-org1-shuttle-pulls',
    ])

    expect(signals[0]?.events[0]).toMatchObject({
      payload: {
        runId,
        goal: 'Review acme/glue#8',
        definitionName: 'review',
        repos: [LINKED],
        pull: {
          repo: 'github-acme--glue',
          fullName: 'acme/glue',
          number: 8,
          headSha: 'aaa',
          baseSha: 'bbb',
        },
      },
    })

    expect(signals[1]?.events[0]).toMatchObject({
      payload: { fullName: 'acme/glue', number: 8, runId },
    })
  })
})

describe('the team a session starts on', () => {
  const offered = offeredTeams([solo, survey], 'solo')

  /** Starts a session on a host that offers two teams of one: solo and survey. */
  function start(env: ShuttleEnv, body: JsonValue) {
    return handleApi({
      env,
      actor,
      teams: offered,
      request: new Request('https://worker.example.com/workspace/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    })
  }

  test('POST /workspace/sessions carries a team the host offers to the session', async () => {
    const { env, signals } = fakeRuns({ workspaceTree: tree })
    const response = await start(env, { folderId: 'f1', goal: 'Fix the build', team: 'survey' })

    expect(response?.status).toBe(200)

    const { runId } = await started(response)

    expect(signals).toHaveLength(1)
    expect(signals[0]?.events[0]).toMatchObject({ payload: { runId, team: 'survey' } })
  })

  test('POST /workspace/sessions names no team when none is asked for, so the default stands', async () => {
    const { env, signals } = fakeRuns({ workspaceTree: tree })
    const response = await start(env, { folderId: 'f1', goal: 'Fix the build' })

    expect(response?.status).toBe(200)
    expect(signals).toHaveLength(1)

    const requested = z
      .object({ payload: z.object({ team: z.string().optional() }) })
      .parse(signals[0]?.events[0])

    expect(requested.payload.team).toBeUndefined()
  })

  test('POST /workspace/sessions refuses a team the host does not offer, and starts nothing', async () => {
    const { env, signals, access } = fakeRuns({ workspaceTree: tree })
    const response = await start(env, { folderId: 'f1', goal: 'Fix the build', team: 'orchestra' })

    expect(response?.status).toBe(400)

    expect(await response?.json()).toMatchObject({
      error: '"orchestra" is not a team offered here',
    })

    expect(signals).toHaveLength(0)
    expect(access).toEqual({})
  })

  test('POST /workspace/sessions refuses the team that reviews, which only a pull request starts', async () => {
    const { env, signals } = fakeRuns({ workspaceTree: tree })
    const response = await start(env, { folderId: 'f1', goal: 'Fix the build', team: 'review' })

    expect(response?.status).toBe(400)
    expect(signals).toHaveLength(0)
  })

  test("a host that declares no team offers Shuttle's own, and refuses one called solo", async () => {
    const { env, signals } = fakeRuns({ workspaceTree: tree })
    const ask = { folderId: 'f1', goal: 'Fix the build' }
    const refused = await send(env, 'POST', '/workspace/sessions', { ...ask, team: 'solo' })

    expect(refused?.status).toBe(400)
    expect(signals).toHaveLength(0)

    const own = await send(env, 'POST', '/workspace/sessions', { ...ask, team: 'engineer' })

    expect(own?.status).toBe(200)
    expect(signals).toHaveLength(1)
  })
})
