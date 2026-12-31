import { describe, expect, test } from 'bun:test'

import { NOTHING_TO_STOP, shellQuote, stopArgv, timedBashArgv } from './exec-argv'

describe('shellQuote', () => {
  test('keeps $, backticks, and newlines literal', () => {
    expect(shellQuote('a$b`c`\nd')).toBe("'a$b`c`\nd'")
  })

  test('escapes embedded single quotes', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`)
  })
})

describe('timedBashArgv', () => {
  test('preserves real newlines in the script argv (does not JSON-escape them)', () => {
    const script = 'rm -f /workspace/demo/restart.sh\ncat /workspace/demo/vite.config.ts'
    const argv = timedBashArgv(script, 120)

    expect(argv).toEqual(['timeout', '-k', '5', '120', 'bash', '-lc', script])
    expect(argv[6]).toContain('\n')
    expect(argv[6]).not.toContain('\\n')
  })

  test('clamps non-positive timeouts to 1 second', () => {
    expect(timedBashArgv('true', 0)[3]).toBe('1')
    expect(timedBashArgv('true', -5)[3]).toBe('1')
  })
})

describe('stopArgv', () => {
  // Read, never run: a kill that got past the check would reach this machine's own processes.
  test('kills nothing until the process id is known to be a whole number above 1', () => {
    const lines = stopArgv('exec-1')[2]?.split('\n') ?? []
    const firstKill = lines.findIndex((line) => line.includes('kill '))

    expect(firstKill).toBeGreaterThan(0)

    expect(lines[firstKill - 1]).toBe(
      `[ "$pid" -gt 1 ] 2>/dev/null || exit ${String(NOTHING_TO_STOP)}`,
    )
  })
})
