import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import { daytonaSandboxName } from '@shuttle/sandbox/daytona'
import {
  connectionsSandboxName,
  orgOfSandbox,
  sandboxesArePersonal,
  userOfSandbox,
  userSandboxName,
} from '@shuttle/sandbox/names'

import { HARNESS_STORAGE_KEY } from '../harness'
import { sandboxNameForSession } from '../session/bind-sandbox'
import { SPONSOR_STORAGE_KEY } from '../session/sponsor'
import { ACCESS_STORAGE_KEY } from '../tenancy/access'
import { fakeEnv } from '../testing/fake-env'

const ORG = 'orgA0000000000000000000000000000'
const session = scopedRunId(ORG, 'session_1')

interface StoredAccess {
  readonly ownerId: string
  readonly memberIds: readonly string[]
  readonly visibility: 'private'
}

type Stored =
  | string
  | StoredAccess
  | { readonly sponsorId: string | null; readonly personal: boolean }

function storageWith(values: Record<string, Stored>): DurableObjectStorage {
  const map = new Map(Object.entries(values))

  // SAFETY: only `get`, `put` and `list` are used by the code under test; the rest of the storage API is not touched.
  return {
    get: async (key: string) => map.get(key),
    put: async (key: string, value: Stored) => {
      map.set(key, value)
    },
    list: async () => new Map(),
  } as DurableObjectStorage
}

const ownedByAlice = {
  [ACCESS_STORAGE_KEY]: { ownerId: 'alice', memberIds: ['bob'], visibility: 'private' },
} satisfies Record<string, Stored>

describe('sandbox names', () => {
  test("a person's sandbox names its organization", () => {
    const name = userSandboxName(ORG, 'alice')

    expect(name).toBe(`user:${ORG}:alice`)
    expect(orgOfSandbox(name)).toBe(ORG)
    expect(orgOfSandbox('folder:f1')).toBeNull()
    expect(orgOfSandbox(`connections:${ORG}:alice`)).toBeNull()
  })

  test('the Daytona name keeps only characters Daytona accepts', () => {
    expect(daytonaSandboxName(`user:${ORG}:alice`)).toBe(`shuttle-user-${ORG}-alice`)
    expect(daytonaSandboxName('folder:a/b c')).toBe('shuttle-folder-a-b-c')
  })

  test('sandboxes are personal only on Daytona', () => {
    expect(sandboxesArePersonal({ SHUTTLE_WORKSPACE_MODE: 'daytona' })).toBe(true)
    expect(sandboxesArePersonal({ SHUTTLE_WORKSPACE_MODE: 'container' })).toBe(false)
    expect(sandboxesArePersonal({})).toBe(false)
  })

  test("only a person's sandbox or machine has a holder whose sign-ins stay in it", () => {
    // A folder's sandbox on Daytona is one the host runs, whoever asked, so sign-ins are carried
    // in and out of it per turn, and no one's are kept there.
    expect(userOfSandbox('folder:org1:f1')).toBeNull()
    expect(userOfSandbox(connectionsSandboxName('org1', 'alice'))).toBeNull()
    expect(userOfSandbox(userSandboxName('org1', 'alice'))).toBe('alice')
    expect(userOfSandbox('local:org1:alice:dev_1')).toBe('alice')
  })
})

describe('sandboxNameForSession', () => {
  const daytona = fakeEnv({ SHUTTLE_WORKSPACE_MODE: 'daytona' })
  // A session on Shuttle's own loop, so nothing is asked of the workspace run.
  const onShuttle = { ...ownedByAlice, [HARNESS_STORAGE_KEY]: 'shuttle' }

  test('elsewhere a session runs in the sandbox it was bound to', async () => {
    const storage = storageWith(onShuttle)

    expect(await sandboxNameForSession(fakeEnv(), storage, session, 'folder:f1')).toBe('folder:f1')

    expect(
      await sandboxNameForSession(
        fakeEnv({ SHUTTLE_WORKSPACE_MODE: 'container' }),
        storage,
        session,
        'folder:f1',
      ),
    ).toBe('folder:f1')
  })

  test("on Daytona a session runs in its owner's sandbox until someone else asks for work", async () => {
    expect(await sandboxNameForSession(daytona, storageWith(onShuttle), session, 'folder:f1')).toBe(
      userSandboxName(ORG, 'alice'),
    )

    expect(
      await sandboxNameForSession(
        daytona,
        storageWith({ ...onShuttle, [SPONSOR_STORAGE_KEY]: 'bob' }),
        session,
        'folder:f1',
      ),
    ).toBe(userSandboxName(ORG, 'bob'))
  })

  test('a session with nobody to work for keeps the sandbox it was bound to', async () => {
    expect(
      await sandboxNameForSession(
        daytona,
        storageWith({ [HARNESS_STORAGE_KEY]: 'shuttle' }),
        session,
        'folder:f1',
      ),
    ).toBe('folder:f1')

    // A run with no organization has no person's sandbox to use either.
    expect(
      await sandboxNameForSession(daytona, storageWith(onShuttle), 'session_1', 'folder:f1'),
    ).toBe('folder:f1')
  })

  test('a host acting as an organization is nobody, and has no sandbox of its own', async () => {
    const storage = storageWith({ ...onShuttle, [SPONSOR_STORAGE_KEY]: 'service_engine' })

    expect(await sandboxNameForSession(daytona, storage, session, 'folder:f1')).toBe('folder:f1')
  })
})
