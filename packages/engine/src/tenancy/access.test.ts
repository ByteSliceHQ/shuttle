import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'

import {
  ACCESS_STORAGE_KEY,
  canOpenSession,
  canShareSession,
  isPublicSession,
  ORGANIZATION_ACCESS,
  readSessionAccess,
  sessionAccessOf,
  SessionAccessSchema,
  type SessionAccess,
  writeSessionAccess,
} from './access'

const alice = { userId: 'alice', role: 'member' as const }
const bob = { userId: 'bob', role: 'member' as const }
const admin = { userId: 'carol', role: 'admin' as const }

function memoryStorage() {
  const values = new Map<string, unknown>()

  return {
    values,
    // SAFETY: the fake hands back exactly what was `put`, so the caller's `T` is what it stored.
    get: async <T>(key: string) => values.get(key) as T | undefined,
    put: async (key: string, value: SessionAccess) => {
      values.set(key, value)
    },
  }
}

describe('session access', () => {
  const privateSession = { ownerId: 'alice', memberIds: [], visibility: 'private' as const }

  test('a private session opens for its owner and the people it is shared with only', () => {
    expect(canOpenSession(privateSession, alice)).toBe(true)
    expect(canOpenSession(privateSession, bob)).toBe(false)
    expect(canOpenSession({ ...privateSession, memberIds: ['bob'] }, bob)).toBe(true)
    // Being an organization admin does not open someone's private session.
    expect(canOpenSession(privateSession, admin)).toBe(false)
  })

  test('a public session opens for everyone in the organization', () => {
    const publicSession = { ...privateSession, visibility: 'public' as const }

    expect(canOpenSession(publicSession, bob)).toBe(true)
    expect(isPublicSession(publicSession)).toBe(true)
    expect(isPublicSession(privateSession)).toBe(false)
  })

  test('a session Shuttle started is public because its record says so', () => {
    expect(SessionAccessSchema.parse(ORGANIZATION_ACCESS)).toEqual(ORGANIZATION_ACCESS)
    expect(canOpenSession(ORGANIZATION_ACCESS, bob)).toBe(true)
    expect(isPublicSession(ORGANIZATION_ACCESS)).toBe(true)
  })

  test('a session with no record opens for no one', () => {
    for (const person of [alice, bob, admin]) {
      expect(canOpenSession(null, person)).toBe(false)
    }

    expect(isPublicSession(null)).toBe(false)
  })

  test('a record that cannot be read opens for no one', async () => {
    for (const stored of [
      'everyone',
      { ownerId: 'alice' },
      { memberIds: [], visibility: 'public' },
      { ownerId: 7, memberIds: [], visibility: 'public' },
    ]) {
      const storage = memoryStorage()

      storage.values.set(ACCESS_STORAGE_KEY, stored)

      const access = await readSessionAccess(storage)

      expect(access).toBeNull()
      expect(canOpenSession(access, alice)).toBe(false)
    }
  })

  test('an automatic review from before they had a record opens for its organization', async () => {
    const review = scopedRunId('orgA0000000000000000000000000000', 'review-acme-api-7-aaaaaaaa')
    const storage = memoryStorage()

    expect(canOpenSession(await sessionAccessOf(storage, review), bob)).toBe(true)

    // Any other session with no record is not known to be anyone's.
    for (const other of ['session_1', 'review-acme-api-7', '3f0c-review-acme-api-7-aaaaaaaa']) {
      expect(await sessionAccessOf(storage, other)).toBeNull()
    }

    // A record that is there decides, even one that cannot be read.
    storage.values.set(ACCESS_STORAGE_KEY, 'everyone')

    expect(await sessionAccessOf(storage, review)).toBeNull()
  })

  test('only the word public makes a session public, with an owner or without one', () => {
    for (const ownerId of ['alice', null]) {
      for (const visibility of [undefined, null, 'private', 'Public', true]) {
        const access = SessionAccessSchema.parse({ ownerId, memberIds: [], visibility })

        expect(access.visibility).toBe('private')
        expect(canOpenSession(access, bob)).toBe(false)
      }
    }
  })

  test('only the owner changes who can open a session', () => {
    const shared = { ...privateSession, memberIds: ['bob'] }

    expect(canShareSession(shared, alice)).toBe(true)
    expect(canShareSession(shared, bob)).toBe(false)
    expect(canShareSession(shared, admin)).toBe(false)
    expect(canShareSession(null, bob)).toBe(false)
  })

  test('a stored record is private by default, cleaned up, and refused when malformed', async () => {
    const storage = memoryStorage()

    expect(await readSessionAccess(storage)).toBeNull()

    const saved = await writeSessionAccess(storage, {
      ownerId: 'alice',
      memberIds: ['bob', 'bob', 'alice', 7],
    })

    expect(saved).toEqual({ ownerId: 'alice', memberIds: ['bob'], visibility: 'private' })
    expect(await readSessionAccess(storage)).toEqual(saved)

    expect(
      SessionAccessSchema.parse({ ownerId: 'alice', memberIds: [], visibility: 'public' })
        .visibility,
    ).toBe('public')

    expect(SessionAccessSchema.safeParse({ ownerId: 'alice' }).success).toBe(false)
    expect(SessionAccessSchema.safeParse({ memberIds: [] }).success).toBe(false)

    return expect(writeSessionAccess(storage, 'everyone')).rejects.toThrow('invalid session access')
  })
})
