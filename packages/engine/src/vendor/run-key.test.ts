import { expect, test } from 'bun:test'

import { isNativeRunKey, isSessionRunKey, nativeRunKey, runKeyPrefix } from './run-key'

test('a run key belongs to the session it starts with, and to no other', () => {
  const id = '1f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e'

  expect(isSessionRunKey('ses:abc', runKeyPrefix('ses:abc') + id)).toBe(true)
  expect(isSessionRunKey('ses:abc', 'ses_abc_def_' + id)).toBe(false)
  expect(isSessionRunKey('ses:abc_def', runKeyPrefix('ses:abc') + id)).toBe(false)
  expect(isSessionRunKey('ses:abc', runKeyPrefix('ses:abc') + 'login')).toBe(false)
})

test("Shuttle's own agents ask under a key of their session that no vendor run can have", () => {
  const key = nativeRunKey('ses:abc')

  expect(isNativeRunKey('ses:abc', key)).toBe(true)
  expect(isNativeRunKey('ses:abc_def', key)).toBe(false)
  expect(isSessionRunKey('ses:abc', key)).toBe(false)
  expect(key).toMatch(/^[A-Za-z0-9_-]{1,120}$/)
})
