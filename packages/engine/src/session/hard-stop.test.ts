import { describe, expect, test } from 'bun:test'

import { isHardStop } from './hard-stop'

describe('isHardStop', () => {
  test('accepts short stop commands only', () => {
    expect(isHardStop('stop')).toBe(true)
    expect(isHardStop('  stop now. ')).toBe(true)
    expect(isHardStop('Cancel that!')).toBe(true)
    expect(isHardStop('abort the workers')).toBe(true)
    expect(isHardStop('stop the build from failing')).toBe(false)
    expect(isHardStop('stop using tailwind, use css modules')).toBe(false)
  })
})
