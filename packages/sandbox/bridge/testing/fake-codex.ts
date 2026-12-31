#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

import {
  definedFields,
  isJsonArray,
  isJsonObject,
  numberField,
  objectField,
  parseJson,
  stringField,
  type JsonValue,
} from '../json.ts'

/**
 * A stand-in for `codex app-server` that speaks just enough of the protocol for the bridge tests.
 * FAKE_CODEX_MODE picks the behaviour: `turn` (default), `hang`, `stubborn` (a `hang` that
 * ignores SIGTERM and SIGINT and outlives its input), `crash`, `login`, `steer` (a turn that
 * waits for one `turn/steer`, then answers with the steered text) or `helper` (a turn whose agent
 * starts another to help it, which finishes first). With
 * FAKE_CODEX_ENV_FILE set, it writes the home it ran in there when a turn starts; with
 * FAKE_CODEX_PID_FILE, its pid when it starts.
 */

const mode = process.env.FAKE_CODEX_MODE ?? 'turn'
const pidFile = process.env.FAKE_CODEX_PID_FILE

if (pidFile !== undefined && pidFile !== '') {
  writeFileSync(pidFile, String(process.pid))
}

if (mode === 'stubborn') {
  process.on('SIGTERM', () => {})
  process.on('SIGINT', () => {})
  setInterval(() => {}, 1000)
}

const send = (message: JsonValue) => process.stdout.write(`${JSON.stringify(message)}\n`)
const note = (method: string, params: JsonValue) => send({ method, params })

const turn = (status: string) => ({ id: 'turn_1', status, error: null, items: [] })

/** Whether turn_1 is running: Codex refuses `turn/steer` for a turn that has ended. */
let active = false

function complete(status: string): void {
  active = false
  note('turn/completed', { turn: turn(status) })
}

/** An agent the turn's own started: it works, reports and ends its turn while the other goes on. */
function playHelper(): void {
  const threadId = 'thr_helper'
  const command = { type: 'commandExecution', id: 'item_helper_cmd', command: 'git diff' }

  note('item/started', { threadId, item: command })

  note('item/completed', {
    threadId,
    item: { ...command, status: 'completed', aggregatedOutput: '', exitCode: 0 },
  })

  note('item/agentMessage/delta', { threadId, delta: 'Two risks.' })
  note('item/completed', { threadId, item: { type: 'reasoning', id: 'r', summary: ['Hm.'] } })

  note('item/completed', {
    threadId,
    item: { type: 'agentMessage', id: 'item_helper_msg', text: 'Two risks for the parent agent.' },
  })

  note('thread/tokenUsage/updated', {
    threadId,
    tokenUsage: { last: { inputTokens: 7, outputTokens: 7 }, modelContextWindow: 400_000 },
  })

  note('error', { threadId, error: { message: 'the helper failed' }, willRetry: false })
  note('turn/completed', { threadId, turn: { ...turn('completed'), id: 'turn_helper' } })
}

function playTurn(): void {
  note('item/reasoning/summaryTextDelta', { delta: 'Checking the tests.' })

  note('item/completed', {
    item: { type: 'reasoning', id: 'item_think', summary: ['Checking the tests.'], content: [] },
  })

  const search = { type: 'webSearch', id: 'item_web', query: 'bun test docs' }

  note('item/started', { item: search })
  note('item/completed', { item: search })

  const command = {
    type: 'commandExecution',
    id: 'item_cmd',
    command: "/bin/bash -lc 'bun test'",
    status: 'inProgress',
  }

  note('item/started', { item: command })

  note('item/completed', {
    item: { ...command, status: 'completed', aggregatedOutput: '3 pass', exitCode: 0 },
  })

  const change = {
    type: 'fileChange',
    id: 'item_patch',
    changes: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }],
    status: 'inProgress',
  }

  note('item/started', { item: change })
  note('item/completed', { item: { ...change, status: 'failed' } })
  note('item/agentMessage/delta', { delta: 'All ' })
  note('item/agentMessage/delta', { delta: 'done.' })
  note('item/completed', { item: { type: 'agentMessage', id: 'item_msg', text: 'All done.' } })

  note('thread/tokenUsage/updated', {
    tokenUsage: { last: { inputTokens: 120, outputTokens: 30 }, modelContextWindow: 400_000 },
  })

  complete('completed')
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = parseJson(line)

  if (!isJsonObject(message)) {
    return
  }

  const id = numberField(message, 'id')
  const params = objectField(message, 'params') ?? {}
  const reply = (result: JsonValue) => send(definedFields({ id, result }))

  switch (stringField(message, 'method')) {
    case 'initialize': {
      reply({ userAgent: 'fake-codex' })
      break
    }

    case 'thread/start': {
      reply({ thread: { id: 'thr_new' }, model: 'gpt-test' })
      break
    }

    case 'thread/resume': {
      if (stringField(params, 'threadId') === 'lost') {
        send(definedFields({ id, error: { code: -32600, message: 'no rollout found' } }))
        break
      }

      reply({ thread: { id: stringField(params, 'threadId') ?? null } })
      break
    }

    case 'turn/start': {
      const envFile = process.env.FAKE_CODEX_ENV_FILE

      if (envFile) {
        const { HOME = null, CODEX_HOME = null } = process.env

        writeFileSync(envFile, JSON.stringify({ HOME, CODEX_HOME }))
      }

      if (process.env.FAKE_CODEX_INPUT_FILE) {
        writeFileSync(process.env.FAKE_CODEX_INPUT_FILE, JSON.stringify(params.input ?? null))
      }

      active = true
      reply({ turn: turn('inProgress') })

      if (mode === 'crash') {
        process.exit(7)
      }

      if (mode === 'helper') {
        playHelper()
        playTurn()
      }

      if (mode === 'turn') {
        // A server request the bridge must refuse rather than leave hanging.
        send({ id: 'srv_1', method: 'item/commandExecution/requestApproval', params: {} })
        playTurn()
      }

      break
    }

    case 'model/list': {
      reply({
        data: [
          {
            id: 'gpt-test',
            model: 'gpt-test',
            displayName: 'GPT Test',
            description: 'The workhorse.',
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: 'low',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
          },
          { id: 'gpt-secret', displayName: 'Hidden', hidden: true },
        ],
        nextCursor: null,
      })

      break
    }

    case 'turn/steer': {
      if (!active || stringField(params, 'expectedTurnId') !== 'turn_1') {
        send(definedFields({ id, error: { code: -32600, message: 'no active turn to steer' } }))
        break
      }

      reply({ turnId: 'turn_1' })

      const input = params.input
      const first = isJsonArray(input) ? input[0] : undefined
      const text = isJsonObject(first) ? (stringField(first, 'text') ?? '') : ''
      const said = `Heard: ${text} (${stringField(params, 'clientUserMessageId') ?? 'no id'})`

      note('item/completed', { item: { type: 'agentMessage', id: 'item_steer', text: said } })
      complete('completed')
      break
    }

    case 'turn/interrupt': {
      reply({})
      complete('interrupted')
      break
    }

    case 'account/login/start': {
      reply({
        type: 'chatgptDeviceCode',
        loginId: 'login_1',
        verificationUrl: 'https://example.test/device',
        userCode: 'ABCD-1234',
      })

      if (mode === 'login') {
        note('account/login/completed', { loginId: 'login_1', success: true, error: null })
      }

      break
    }

    case undefined:

    default: {
      break
    }
  }
})
