import { expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import type { EventInput } from '@swirls/looms/core'
import { createLooms } from '@swirls/looms/runtime'

import { workspaceRunId } from '../config'
import type { EngineEnv } from '../env'
import { ORGANIZATION_ACCESS, type SessionAccess } from '../tenancy/access'
import { fakeEnv } from '../testing/fake-env'
import { pulls } from './module'
import { pullsModule } from './scope'
import { setRepoPolicy } from './signals'

const ORG = 'orgA0000000000000000000000000000'

test('an automatic review is recorded as its organization’s before it is asked for', async () => {
  const done: { run: string; what: SessionAccess | string }[] = []
  const { promise: asked, resolve } = Promise.withResolvers<void>()

  const namespace = {
    getByName: (run: string) => ({
      setAccess: async (access: SessionAccess) => {
        done.push({ run, what: access })
        return access
      },
      signal: async (events: readonly EventInput[]) => {
        done.push(...events.map((event) => ({ run, what: event.type })))
        resolve()
      },
    }),
  }

  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: the namespace answers getByName, and each stub the two calls the launch makes to a run.
  const env = fakeEnv({ LOOMS_RUN: namespace as unknown as EngineEnv['LOOMS_RUN'] })
  const looms = createLooms({ modules: [pulls({ env })] })
  const runId = scopedRunId(ORG, 'shuttle-pulls')

  await looms.launchRun({ kind: 'shuttle-pulls', definitionName: 'pulls', runId, input: {} })

  await looms.signal(runId, [
    setRepoPolicy({
      fullName: 'acme/api',
      installationId: 1,
      folders: [{ folderId: 'folder_1', autoReview: 'all' }],
    }),
    pullsModule.input('pull.upserted', {
      installationId: 1,
      fullName: 'acme/api',
      number: 7,
      action: 'opened',
      title: 'First',
      body: '',
      url: 'https://github.com/acme/api/pull/7',
      draft: false,
      author: { login: 'ada', avatarUrl: '' },
      headRef: 'feature',
      headSha: 'aaaaaaaaaa',
      baseRef: 'main',
      baseSha: 'bbbbbbbbbb',
      additions: 1,
      deletions: 0,
      reviewDecision: 'none',
      checkRollup: 'pending',
      updatedAt: 100,
      isFork: false,
      state: 'open',
    }),
  ])

  await asked

  expect(done).toEqual([
    { run: scopedRunId(ORG, 'review-acme-api-7-aaaaaaaa'), what: ORGANIZATION_ACCESS },
    { run: workspaceRunId(env, ORG), what: 'workspace.session.requested' },
  ])
})
