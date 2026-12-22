import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { JsonValue } from './json.ts'
import { takeSteers, watchSteers } from './main.ts'
import { BRIDGE_STEER_DIR, type BridgeDeliverSteer, type BridgeEventBody } from './protocol.ts'

function runDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'shuttle-steer-'))

  mkdirSync(join(dir, BRIDGE_STEER_DIR))

  return dir
}

/** Leaves a message as the Worker does; `age` seconds old, so tests can order them. */
function leave(dir: string, steer: JsonValue, id: string, age = 0) {
  const path = join(dir, BRIDGE_STEER_DIR, `${id}.steer.json`)
  const at = Date.now() / 1000 - age

  writeFileSync(path, JSON.stringify(steer))
  utimesSync(path, at, at)
}

describe('takeSteers', () => {
  test('returns each message once, oldest first', () => {
    const dir = runDir()

    leave(dir, { messageId: 'msg_b', text: 'Second' }, 'msg_b', 1)
    leave(dir, { messageId: 'msg_a', text: 'First' }, 'msg_a', 5)

    expect(takeSteers(dir)).toEqual([
      { messageId: 'msg_a', text: 'First' },
      { messageId: 'msg_b', text: 'Second' },
    ])

    expect(takeSteers(dir)).toEqual([])
    expect(existsSync(join(dir, BRIDGE_STEER_DIR, 'msg_a.steer.json.taken'))).toBe(true)
  })

  test('drops a file whose id does not match the message inside it', () => {
    const dir = runDir()

    leave(dir, { messageId: 'msg_other', text: 'Mislabelled' }, 'msg_a')
    leave(dir, { text: 'No id' }, 'msg_b')

    expect(takeSteers(dir)).toEqual([])
  })

  test('returns nothing when no message has been left', () => {
    expect(takeSteers(mkdtempSync(join(tmpdir(), 'shuttle-steer-')))).toEqual([])
  })
})

describe('watchSteers', () => {
  test('hands messages on once the harness can take them and reports them on turn_done', async () => {
    const dir = runDir()
    const events: BridgeEventBody[] = []
    const watcher = watchSteers(dir, (event) => events.push(event), 10)
    const handed: string[] = []

    leave(dir, { messageId: 'msg_1', text: 'Use bun' }, 'msg_1')

    // Nothing is handed on before the harness says it can take a message.
    await Bun.sleep(40)
    expect(events).toEqual([])

    const deliver: BridgeDeliverSteer = (steer) => {
      handed.push(steer.messageId)

      return Promise.resolve(true)
    }

    const release = watcher.inbox.accept(deliver)

    await Bun.sleep(20)
    leave(dir, { messageId: 'msg_2', text: 'And lint' }, 'msg_2')
    await Bun.sleep(40)
    release()

    watcher.emit({ type: 'turn_done', status: 'completed', text: 'Done.' })

    expect(handed).toEqual(['msg_1', 'msg_2'])

    expect(events).toEqual([
      { type: 'steer_delivered', messageId: 'msg_1' },
      { type: 'steer_delivered', messageId: 'msg_2' },
      {
        type: 'turn_done',
        status: 'completed',
        text: 'Done.',
        deliveredMessageIds: ['msg_1', 'msg_2'],
      },
    ])
  })

  test('holds a message the agent cannot take, and what is still waiting when the turn ends', async () => {
    const dir = runDir()
    const events: BridgeEventBody[] = []
    const watcher = watchSteers(dir, (event) => events.push(event), 10)

    watcher.inbox.accept(() => Promise.resolve(false))
    leave(dir, { messageId: 'msg_1', text: 'Refused' }, 'msg_1')
    await Bun.sleep(40)
    watcher.stop()

    // A harness that cannot take messages mid-run (Cursor, say) never accepts any.
    const otherDir = runDir()
    const later = watchSteers(otherDir, (event) => events.push(event), 10)

    leave(otherDir, { messageId: 'msg_2', text: 'Never offered' }, 'msg_2')
    await Bun.sleep(40)
    later.emit({ type: 'turn_done', status: 'completed', text: 'Done.' })

    expect(events).toEqual([
      {
        type: 'steer_held',
        messageId: 'msg_1',
        reason: 'the agent could not take it while it worked',
      },
      {
        type: 'steer_held',
        messageId: 'msg_2',
        reason: 'the run ended before the agent could take it',
      },
      { type: 'turn_done', status: 'completed', text: 'Done.' },
    ])
  })

  test('passes other events through untouched', () => {
    const events: BridgeEventBody[] = []
    const watcher = watchSteers(runDir(), (event) => events.push(event), 10)

    watcher.emit({ type: 'message', text: 'Working.' })
    watcher.stop()

    expect(events).toEqual([{ type: 'message', text: 'Working.' }])
  })
})
