import { describe, expect, test } from 'bun:test'

import { sendComment, unsentFor, type CommentDelivery } from './session-preview'

interface Said {
  readonly id: string
  readonly text: string
  readonly attachments: readonly string[]
}

/** A way to a session that keeps what it was sent, and fails while `down` holds the session. */
function delivery(down: ReadonlySet<string>) {
  const said: Said[] = []
  const uploaded: string[] = []

  const via: CommentDelivery = {
    upload: async (id, image) => {
      uploaded.push(`${id}:${image.name}`)

      return `asset_${image.name}`
    },
    say: async (message) => {
      if (down.has(message.id)) {
        throw new Error('The session is not there.')
      }

      said.push({ id: message.id, text: message.text, attachments: message.attachments })
    },
  }

  return { via, said, uploaded }
}

const shot = new File(['png'], 'shot.png', { type: 'image/png' })

describe('a comment made on a session preview', () => {
  test('goes to its session as a message, its screenshot uploaded there first', async () => {
    const { via, said, uploaded } = delivery(new Set())

    expect(await sendComment(via, 'run_a', { text: 'Make it blue', image: shot })).toBeNull()
    expect(uploaded).toEqual(['run_a:shot.png'])
    expect(said).toEqual([{ id: 'run_a', text: 'Make it blue', attachments: ['asset_shot.png'] }])
  })

  test('is kept with the session it was made on when it does not get there', async () => {
    const down = new Set(['run_a'])
    const { via, said } = delivery(down)
    const unsent = await sendComment(via, 'run_a', { text: 'Make it blue', image: undefined })

    expect(unsent).toEqual({
      id: 'run_a',
      text: 'Make it blue',
      image: undefined,
      reason: 'The session is not there.',
    })

    // The view now shows another session: the comment is not that session's to show or send.
    expect(unsentFor(unsent, 'run_b')).toBeNull()
    // Back on the session it was made on, it is offered again, and sent there.
    const offered = unsentFor(unsent, 'run_a')

    expect(offered).toBe(unsent)

    down.clear()

    expect(offered === null ? undefined : await sendComment(via, offered.id, offered)).toBeNull()
    expect(said).toEqual([{ id: 'run_a', text: 'Make it blue', attachments: [] }])
  })

  test('there is nothing to send again when every comment got there', () => {
    expect(unsentFor(null, 'run_a')).toBeNull()
  })
})
