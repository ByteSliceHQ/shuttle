import { describe, expect, test } from 'bun:test'

import type { JsonValue } from '@swirls/looms/core'

import { readSessionLaunch } from './session-launch'

const answering =
  (body: JsonValue, status = 200) =>
  async () =>
    Response.json(body, { status })

describe('readSessionLaunch', () => {
  test('reads the team a session was started on from its work projection', async () => {
    expect(await readSessionLaunch(answering({ value: { team: 'solo', entries: [] } }))).toEqual({
      team: 'solo',
      review: false,
    })
  })

  test('says a session on a pull request reviews', async () => {
    expect(await readSessionLaunch(answering({ value: { review: true } }))).toEqual({
      team: null,
      review: true,
    })
  })

  test('names no team for a session that recorded none, one not started, and one it cannot read', async () => {
    const none = { team: null, review: false }

    expect(await readSessionLaunch(answering({ value: { entries: [] } }))).toEqual(none)
    expect(await readSessionLaunch(answering({ value: null }))).toEqual(none)
    expect(await readSessionLaunch(answering({ error: 'not found' }, 404))).toEqual(none)

    expect(
      await readSessionLaunch(async () => {
        throw new Error('the run is not reachable')
      }),
    ).toEqual(none)
  })
})
