import { describe, expect, test } from 'bun:test'

import { sessionsOnDisk } from './sessions-on-disk'

const answering = (stdout: string, exitCode = 0) => ({
  exec: async () => ({ stdout, stderr: exitCode === 0 ? '' : 'no such machine', exitCode }),
})

describe('sessionsOnDisk', () => {
  test('names every session with files there, and what each has', async () => {
    const listing = './o-org1-a/web\n./o-org1-a/notes.md\n./o-org1-b/api\n'

    expect(await sessionsOnDisk(answering(listing))).toEqual([
      { runId: 'o-org1-a', entries: ['web', 'notes.md'] },
      { runId: 'o-org1-b', entries: ['api'] },
    ])

    expect(await sessionsOnDisk(answering(''))).toEqual([])
  })

  test('a disk that could not be read is not an empty one', () => {
    expect(sessionsOnDisk(answering('', 1))).rejects.toThrow('no such machine')
  })
})
