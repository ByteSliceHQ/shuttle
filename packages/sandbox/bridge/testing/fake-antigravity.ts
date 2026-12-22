#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

import type { JsonValue } from '../json.ts'
import { ANTIGRAVITY_COMPANION_FILES, ANTIGRAVITY_TOKEN_FILE } from '../protocol.ts'

/**
 * A stand-in for the Antigravity CLI (`agy`) that prints just enough of its output for the bridge
 * tests. FAKE_AGY_MODE picks the behaviour: `turn` (default), `echo-prompt` (replies with the
 * prompt and arguments it was given), `fail`, `hang`, and `reject-login`. A conversation id of
 * `lost` is one this machine does not have.
 */

const mode = process.env.FAKE_AGY_MODE ?? 'turn'
const args = process.argv.slice(2)
const print = (line: JsonValue) => process.stdout.write(`${JSON.stringify(line)}\n`)

function option(name: string): string | undefined {
  const index = args.indexOf(name)

  return index >= 0 ? args[index + 1] : undefined
}

if (args[0] === 'models') {
  process.stdout.write('Fetching available models...\n')
  process.stdout.write('gemini-4-neon-high\tGemini 4 Neon (High)\n')
  process.stdout.write('gemini-pro-orchestrator-neon\tOrchestrator (Neon)\n')
  process.exit(0)
}

if (args.length === 0) {
  // The interactive screen: a first-run choice (the real CLI has none today, but may), the
  // sign-in method, then the link and a code.
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const keys = lines[Symbol.asyncIterator]()

  // Enter arrives as a carriage return on a terminal; readline splits on it as well.
  const next = async () => (await keys.next()).value ?? ''

  process.stdout.write('\u001B[1mChoose a colour scheme\u001B[0m\n> Dark\n  Light\n')
  await next()

  process.stdout.write(
    ' Welcome to the Antigravity CLI. You are currently not signed in.\n Select login method:\n > 1. Google OAuth\n   2. Use a Google Cloud project\n',
  )

  await next()

  process.stdout.write(
    " Copy and paste the URL or click on the link below:\n https://example.test/agy-login?state=xyz\n If you aren't automatically redirected, paste the authorization code below:\n",
  )

  const code = (await next()).trim()

  if (mode === 'reject-login' || code !== 'good-code') {
    // The real CLI stays on screen, waiting for a key, after it refuses a code.
    process.stdout.write(
      '\n Got an error: token exchange failed: oauth2: "invalid_grant" "Bad Request"\n Press any key to go back.\n',
    )

    process.on('SIGTERM', () => process.exit(143))
    setInterval(() => {}, 1_000)
  } else {
    for (const path of [ANTIGRAVITY_TOKEN_FILE, ...ANTIGRAVITY_COMPANION_FILES]) {
      const full = join(homedir(), path)

      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, JSON.stringify({ auth_method: 'consumer', token: 'fake' }))
    }

    // The interactive screen stays up after signing in, until it is closed.
    process.stdout.write('\nSigned in. What would you like to build?\n')
    process.on('SIGTERM', () => process.exit(143))
    setInterval(() => {}, 1_000)
  }
} else {
  const conversation = option('--conversation')
  const prompt = args.at(-1) ?? ''

  if (conversation === 'lost') {
    process.stderr.write('Error: conversation lost not found\n')
    process.exit(1)
  }

  const id = conversation ?? 'conv_new'

  print({
    event: 'init',
    conversation_id: id,
    init: { cwd: process.cwd(), tools: ['run_command'], permission_mode: 'always-proceed' },
  })

  if (mode === 'fail') {
    print({
      event: 'result',
      result: {
        conversation_id: id,
        status: 'ERROR',
        response: '',
        error: 'invalid model selection: nope',
      },
    })

    process.exit(1)
  }

  if (mode === 'hang') {
    process.on('SIGINT', () => {
      print({ event: 'result', result: { conversation_id: id, status: 'CANCELED', response: '' } })
      process.exit(130)
    })

    setInterval(() => {}, 1_000)
  } else {
    const reply = mode === 'echo-prompt' ? JSON.stringify({ prompt, args }) : 'Done.'

    const step = (index: number, state: string, body: { [key: string]: JsonValue }) =>
      print({
        event: 'step_update',
        step_update: { conversation_id: id, step_index: index, state, ...body },
      })

    step(0, 'DONE', { step_type: 'user_input' })
    step(1, 'ACTIVE', { step_type: 'agent_response', text_delta: 'Look' })
    step(1, 'ACTIVE', { step_type: 'agent_response', text_delta: 'ing' })
    step(1, 'DONE', { step_type: 'agent_response' })

    step(2, 'ACTIVE', {
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' } },
    })

    step(2, 'DONE', {
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: {
        name: 'run_command',
        parameters: { CommandLine: 'ls' },
        output: 'README.md\n',
      },
    })

    step(3, 'DONE', {
      step_type: 'tool',
      tool_name: 'edit_file',
      tool_info: {
        name: 'edit_file',
        parameters: JSON.stringify({ Path: 'notes.md' }),
        error: { type: 'permission', message: 'read-only file system' },
      },
    })

    step(4, 'ACTIVE', { step_type: 'agent_response', text_delta: reply })
    step(4, 'DONE', { step_type: 'agent_response' })

    print({
      event: 'result',
      result: {
        conversation_id: id,
        status: 'SUCCESS',
        response: reply,
        usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
      },
    })

    process.exit(0)
  }
}
