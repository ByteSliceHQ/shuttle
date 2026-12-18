import { describe, expect, test } from 'bun:test'

import {
  DEFAULT_TEAM,
  frameTask,
  onTeam,
  parseTeam,
  readPinnedTeam,
  TEAM_STORAGE_KEY,
  writeStoredTeam,
} from './team'
import { memoryStorage } from './testing/memory-storage'

describe('parseTeam', () => {
  test('reads which vendor agents are on, and counts the rest as off', () => {
    expect(parseTeam({ codex: true, claudeCode: true })).toEqual({
      codex: true,
      claudeCode: true,
      cursor: false,
      antigravity: false,
    })

    expect(parseTeam({ cursor: true })).toMatchObject({ cursor: true, codex: false })
    expect(parseTeam({ antigravity: true })).toMatchObject({ antigravity: true })
  })

  test('ignores what a team stored before it named only vendor agents', () => {
    const stored = { workers: true, codex: true, preset: 'none' }

    expect(parseTeam(stored)).toEqual({ ...DEFAULT_TEAM, codex: true })
  })

  test('rejects values that are not a team', () => {
    expect(parseTeam(null)).toBeNull()
  })
})

describe('onTeam', () => {
  test('matches each vendor agent to its own switch', () => {
    const team = { ...DEFAULT_TEAM, codex: true }

    expect(onTeam(team, 'codex')).toBe(true)
    expect(onTeam(team, 'claude-code')).toBe(false)
    expect(onTeam(team, 'cursor')).toBe(false)
    expect(onTeam({ ...DEFAULT_TEAM, cursor: true }, 'cursor')).toBe(true)
    expect(onTeam(team, 'antigravity')).toBe(false)
    expect(onTeam({ ...DEFAULT_TEAM, antigravity: true }, 'antigravity')).toBe(true)
  })
})

describe('stored team', () => {
  test('is unset until written, then round-trips', async () => {
    const storage = memoryStorage()

    expect(await readPinnedTeam(storage)).toBeNull()
    expect(await writeStoredTeam(storage, { codex: true })).toMatchObject({ codex: true })
    expect(await readPinnedTeam(storage)).toEqual({ ...DEFAULT_TEAM, codex: true })
    expect(writeStoredTeam(storage, null)).rejects.toThrow('invalid team')
  })

  test('ignores a stored value that is not a team', async () => {
    expect(await readPinnedTeam(memoryStorage([[TEAM_STORAGE_KEY, 7]]))).toBeNull()
  })
})

describe('task framing', () => {
  test('review and plan tasks forbid edits; build tasks pass through', () => {
    expect(frameTask('Add a README', undefined)).toBe('Add a README')
    expect(frameTask('Add a README', 'build')).toBe('Add a README')
    expect(frameTask('Check the README', 'review')).toContain('Do not modify any files')
    expect(frameTask('Check the README', 'review')).toContain('Check the README')
    expect(frameTask('Design the README', 'plan')).toContain('implementation plan')
  })
})
