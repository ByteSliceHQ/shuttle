import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { z } from 'zod'

import { PLAN_LIMITS, type PlanItem } from '@shuttle/core/session-progress'
import type { AgentRunInput } from '@shuttle/sandbox/agent-runs'
import {
  BRIDGE_PLAN_LIMITS,
  type BridgeAskAnswer,
  type BridgeEventBody,
  type BridgePlanAnswer,
  type BridgeSteer,
  type BridgeTurnRequest,
} from '@shuttle/sandbox/bridge/protocol'
import {
  defineSkillBundle,
  resolveSkills,
  skillsInstructions,
  skillsRoot,
} from '@shuttle/sandbox/skills'
import { defineTool } from '@swirls/looms/agent'
import type { LlmCompleteArgs } from '@swirls/looms/agent'
import type { EventInput, JsonObject } from '@swirls/looms/core'

import { createUpdatePlanTool } from '../agents/tools/plan'
import type { CredentialPayload } from '../credentials/store'
import { bindStepObserver, bindThinkingObserver, bindTurnThread } from '../llm'
import { planStore } from '../session/plan'
import { memoryStorage } from '../testing/memory-storage'
import {
  BROWSER_INSTRUCTIONS,
  MID_RUN_MESSAGES_INSTRUCTIONS,
  describeProposalOutcome,
  OPEN_PREVIEW_INSTRUCTIONS,
  PORT_INSTRUCTIONS,
  PULL_REQUEST_INSTRUCTIONS,
  recapOf,
  runVendorTurn,
  SANDBOX_INSTRUCTIONS,
  UPDATE_PLAN_INSTRUCTIONS,
  type VendorTurnDeps,
} from './turn'

const QUESTION_ID = '1f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e'

/** A sandbox whose agent run plays back `pages` of events, one page per read. */
function fakeSandbox(pages: BridgeEventBody[][], collected: Record<string, string> = {}) {
  const started: AgentRunInput[] = []
  const stopped: string[] = []
  const steers: { runKey: string; steer: BridgeSteer }[] = []
  const answers: { runKey: string; questionId: string; answer: BridgeAskAnswer }[] = []
  const planAnswers: { runKey: string; planId: string; answer: BridgePlanAnswer }[] = []
  let seq = 0
  let cursor = 0
  let stopAfterRead = false
  let swept = 0

  const sandbox: VendorTurnDeps['sandbox'] = {
    startAgentRun: async (input) => {
      started.push(input)
      return { started: true }
    },
    readAgentEvents: async (_runKey, offset) => {
      const body = stopAfterRead
        ? [{ type: 'turn_done', status: 'interrupted', text: '' } as const]
        : (pages[cursor] ?? [])

      cursor += 1

      const events = body.map((event) => {
        seq += 1
        return { ...event, seq, at: seq }
      })

      return {
        events,
        offset: offset + events.length,
        done: events.some((event) => event.type === 'turn_done'),
      }
    },
    agentRunState: async () => ({ state: cursor > pages.length + 1 ? 'exited' : 'running' }),
    stopAgentRun: async (runKey) => {
      stopped.push(runKey)
      stopAfterRead = true
      return { ok: true }
    },
    collectAgentFiles: async () => ({ files: collected }),
    removeAgentHome: async () => ({ ok: true }),
    sweepAgentHomes: async () => {
      swept += 1
      return { ok: true }
    },
    sendAgentSteer: async (runKey, steer) => {
      steers.push({ runKey, steer })
      return { written: true }
    },
    sendAskAnswer: async (runKey, questionId, answer) => {
      answers.push({ runKey, questionId, answer })
      return { delivered: true }
    },
    sendPlanAnswer: async (runKey, planId, answer) => {
      planAnswers.push({ runKey, planId, answer })
      return { delivered: true }
    },
  }

  return { sandbox, started, stopped, steers, answers, planAnswers, swept: () => swept }
}

const SKILLS = resolveSkills('run 1', [
  defineSkillBundle('house', {
    style: { 'SKILL.md': '---\ndescription: How this team writes code.\n---\n' },
  }),
]).skills

function deps(
  sandbox: VendorTurnDeps['sandbox'],
  overrides: Partial<VendorTurnDeps> = {},
): VendorTurnDeps & { saved: CredentialPayload[] } {
  const saved: CredentialPayload[] = []

  return {
    harness: 'codex',
    runId: 'run 1',
    cwd: '/workspace/.wt/run 1/demo',
    sandbox,
    storage: memoryStorage(),
    credentials: {
      get: async () => ({ files: { '.codex/auth.json': 'b2xk' } }),
      put: async (_harness, payload) => {
        saved.push(payload)
      },
    },
    sleep: async () => {},
    newRunKey: () => 'key',
    saved,
    ...overrides,
  }
}

/** A credential lookup that answers `payload` and never saves anything. */
function connected(payload: CredentialPayload | null): VendorTurnDeps['credentials'] {
  return { get: async () => payload, put: async () => {} }
}

function args(overrides: Partial<LlmCompleteArgs> = {}): LlmCompleteArgs {
  return {
    agent: { name: 'lead', version: '1' },
    turn: 1,
    input: 'Add a README',
    instructions: 'You are the lead.',
    messages: [
      { role: 'user', content: 'first task' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'Add a README' },
    ],
    tools: [],
    run: { runId: 'run 1', threadId: 'thr_1', attributes: {}, secrets: {} },
    ...overrides,
  }
}

describe('SANDBOX_INSTRUCTIONS', () => {
  test('say how a preview is reached', () => {
    expect(SANDBOX_INSTRUCTIONS).toContain('a server on 127.0.0.1 cannot be previewed')
    expect(SANDBOX_INSTRUCTIONS).not.toContain('Open preview on port N')
    expect(PORT_INSTRUCTIONS).toContain('Open preview on port N')
    expect(OPEN_PREVIEW_INSTRUCTIONS).toContain('call open_preview')
    expect(SANDBOX_INSTRUCTIONS).toContain('never a hard-coded ws://')
  })

  test('the way they give to keep a server running survives the end of the command', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shuttle-detach-'))
    const line = SANDBOX_INSTRUCTIONS.split('\n').find((text) => text.includes('<command>')) ?? ''

    const command = line
      .trim()
      .replace('<command>', () => `sh -c 'echo $$ > ${dir}/pid; exec sleep 30'`)
      .replaceAll('/tmp/<name>', `${dir}/server`)

    // As a sandbox that ends a command's process group when the command returns (Archil).
    const shell = Bun.spawn(['bash', '-c', command], { detached: true, stdout: 'ignore' })

    await shell.exited

    for (let i = 0; i < 100 && !existsSync(join(dir, 'pid')); i++) {
      await Bun.sleep(20)
    }

    try {
      process.kill(-shell.pid, 'SIGKILL')
    } catch {
      // Nothing was left in it.
    }

    await Bun.sleep(200)

    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))

    expect(() => process.kill(pid, 0)).not.toThrow()

    process.kill(pid, 'SIGKILL')
  })
})

describe('runVendorTurn', () => {
  test('runs the latest user message and reports each thing the agent did, in order', async () => {
    const { sandbox, started } = fakeSandbox([
      [{ type: 'thread', vendorThreadId: 'thr_1', model: 'gpt-test' }],
      [],
      [
        { type: 'thought_delta', delta: 'Plan. ' },
        { type: 'thought', text: 'Plan.' },
        { type: 'text_delta', delta: 'Looking. ' },
        { type: 'message', text: 'Looking.' },
        { type: 'tool_started', id: 't1', kind: 'command', title: 'ls' },
        {
          type: 'tool_finished',
          id: 't1',
          kind: 'command',
          title: 'ls',
          status: 'completed',
          output: 'a.ts',
        },
        { type: 'tool_started', id: 't2', kind: 'web_search', title: 'tailwind docs' },
        {
          type: 'tool_finished',
          id: 't2',
          kind: 'web_search',
          title: 'tailwind docs',
          status: 'failed',
        },
        { type: 'browser_query', id: QUESTION_ID, query: '{"what":"summary"}' },
        { type: 'text_delta', delta: 'Added the README.' },
        { type: 'message', text: 'Added the README.' },
        { type: 'usage', input: 100, output: 20 },
        { type: 'turn_done', status: 'completed', text: 'Added the README.' },
      ],
    ])

    const controller = new AbortController()
    const seen: string[] = []

    bindThinkingObserver(controller.signal, {
      reset: () => {},
      onDelta: () => {},
      onComplete: () => {
        seen.push('thinking-complete')
      },
    })

    bindStepObserver(controller.signal, {
      onStep: (step) => {
        seen.push(JSON.stringify(step))
      },
    })

    const result = await runVendorTurn(
      deps(sandbox),
      args({
        signal: controller.signal,
        onTextDelta: (delta) => {
          seen.push(`text:${delta}`)
        },
        onThinkingDelta: (delta) => {
          seen.push(`thinking:${delta}`)
        },
      }),
    )

    // Only the last message is the turn's reply. Earlier ones are steps of their own.
    expect(result).toEqual({
      message: { role: 'assistant', content: 'Added the README.' },
      usage: { input: 100, output: 20 },
    })

    expect(started).toEqual([
      {
        runKey: 'run_1_key',
        mode: 'turn',
        ownHome: true,
        conversations: '8a2bb065b97f7dcc',
        request: {
          harness: 'codex',
          prompt: 'Add a README',
          cwd: '/workspace/.wt/run 1/demo',
          instructions: [
            SANDBOX_INSTRUCTIONS,
            PORT_INSTRUCTIONS,
            BROWSER_INSTRUCTIONS,
            MID_RUN_MESSAGES_INSTRUCTIONS,
          ].join('\n'),
          shuttleTools: { proposePullRequest: false, browser: true },
          recap: recapOf([
            { role: 'user', content: 'first task' },
            { role: 'assistant', content: 'ok' },
          ]),
        },
        files: { '.codex/auth.json': 'b2xk' },
      },
    ])

    expect(seen.map((line) => line.replace(/"durationMs":\d+/, '"durationMs":0'))).toEqual([
      '{"type":"started","harness":"codex","label":"Codex","model":"gpt-test"}',
      'thinking:Plan. ',
      '{"type":"thought","text":"Plan.","durationMs":0}',
      'text:Looking. ',
      '{"type":"message","text":"Looking."}',
      '{"type":"tool_started","toolCall":{"id":"t1","name":"bash","arguments":{"command":"ls"}}}',
      '{"type":"tool_finished","toolCallId":"t1","result":"a.ts"}',
      '{"type":"tool_started","toolCall":{"id":"t2","name":"web_search","arguments":{"query":"tailwind docs"}}}',
      '{"type":"tool_finished","toolCallId":"t2","result":"","error":"failed"}',
      `{"type":"browser_query","runKey":"run_1_key","requestId":"${QUESTION_ID}","query":"{\\"what\\":\\"summary\\"}"}`,
      'text:Added the README.',
    ])
  })

  test('hands the agent every message sent while its last turn ran', async () => {
    const { sandbox, started } = fakeSandbox([
      [{ type: 'turn_done', status: 'completed', text: 'Done.' }],
    ])

    await runVendorTurn(
      deps(sandbox),
      args({
        messages: [
          { role: 'user', content: 'first task' },
          { role: 'assistant', content: 'ok' },
          { role: 'user', content: 'Rewrite it in TypeScript' },
          { role: 'user', content: 'and add Vite' },
        ],
      }),
    )

    expect(started[0]?.request).toMatchObject({
      prompt: 'Rewrite it in TypeScript\n\nand add Vite',
    })
  })

  test('a failed tool keeps its output and says how it ended, with paths inside the worktree', async () => {
    const controller = new AbortController()
    const seen: string[] = []

    bindStepObserver(controller.signal, {
      onStep: (step) => {
        if (step.type !== 'started') {
          seen.push(JSON.stringify(step))
        }
      },
    })

    const file = '/workspace/.wt/run 1/demo/src/a.ts'

    const { sandbox } = fakeSandbox([
      [
        { type: 'tool_started', id: 't3', kind: 'file_change', title: file },
        {
          type: 'tool_finished',
          id: 't3',
          kind: 'file_change',
          title: file,
          status: 'failed',
          output: 'no match',
          exitCode: 2,
        },
        { type: 'turn_done', status: 'completed', text: 'done' },
      ],
    ])

    await runVendorTurn(deps(sandbox), args({ signal: controller.signal }))

    expect(seen).toEqual([
      '{"type":"tool_started","toolCall":{"id":"t3","name":"edit_file","arguments":{"path":"src/a.ts"}}}',
      '{"type":"tool_finished","toolCallId":"t3","result":"no match","error":"exit code 2"}',
    ])
  })

  test('a stopped turn still records what the agent had said', async () => {
    const controller = new AbortController()
    const seen: string[] = []

    bindStepObserver(controller.signal, {
      onStep: (step) => {
        seen.push(step.type === 'message' ? step.text : step.type)
      },
    })

    const { sandbox } = fakeSandbox([[{ type: 'message', text: 'Half way there.' }], [], []])

    const pending = runVendorTurn(
      deps(sandbox, {
        sleep: async () => {
          controller.abort()
        },
      }),
      args({ signal: controller.signal }),
    )

    expect(pending).rejects.toThrow('Aborted')
    await pending.catch(() => {})
    expect(seen).toEqual(['started', 'Half way there.'])
  })

  test('the next turn continues the vendor conversation', async () => {
    const first = fakeSandbox([
      [
        { type: 'thread', vendorThreadId: 'thr_1' },
        { type: 'turn_done', status: 'completed', text: 'one' },
      ],
    ])

    const storage = memoryStorage()

    await runVendorTurn(deps(first.sandbox, { storage }), args())

    const second = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'two' }]])

    await runVendorTurn(deps(second.sandbox, { storage, newRunKey: () => 'key2' }), args())

    expect(second.started[0]?.request).toMatchObject({ vendorThreadId: 'thr_1' })
    expect(second.started[0]?.runKey).toBe('run_1_key2')
  })

  test('the chosen model and effort go to the agent, and nothing is sent when none is chosen', async () => {
    const turn: BridgeEventBody[] = [{ type: 'turn_done', status: 'completed', text: 'ok' }]
    const chosen = fakeSandbox([turn])

    await runVendorTurn(
      deps(chosen.sandbox, { choice: { model: 'gpt-6-astra', effort: 'high' } }),
      args(),
    )

    expect(chosen.started[0]?.request).toMatchObject({ model: 'gpt-6-astra', effort: 'high' })

    const unset = fakeSandbox([turn])

    await runVendorTurn(deps(unset.sandbox, { choice: {} }), args())

    expect(unset.started[0]?.request).not.toHaveProperty('model')
    expect(unset.started[0]?.request).not.toHaveProperty('effort')
  })

  test('a restart mid-turn rejoins the run instead of starting a second agent', async () => {
    const storage = memoryStorage()

    const interrupted = fakeSandbox([[{ type: 'text_delta', delta: 'working' }]])

    interrupted.sandbox.agentRunState = async () => {
      throw new Error('durable object restarted')
    }

    expect(runVendorTurn(deps(interrupted.sandbox, { storage }), args())).rejects.toThrow(
      'restarted',
    )

    await Bun.sleep(10)

    const resumed = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'finished' }]])
    const result = await runVendorTurn(deps(resumed.sandbox, { storage }), args())

    expect(resumed.started).toEqual([])
    expect(result.message.content).toBe('finished')
  })

  test('different agents keep separate vendor conversations', async () => {
    const storage = memoryStorage()

    const page: BridgeEventBody[][] = [
      [
        { type: 'thread', vendorThreadId: 'thr_lead' },
        { type: 'turn_done', status: 'completed', text: 'x' },
      ],
    ]

    await runVendorTurn(deps(fakeSandbox(page).sandbox, { storage }), args())

    const aside = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'y' }]])

    await runVendorTurn(
      deps(aside.sandbox, { storage }),
      args({ instructions: 'You are the aside.' }),
    )

    expect(aside.started[0]?.request).not.toHaveProperty('vendorThreadId')
  })

  test('a team member keeps one conversation across tasks from different threads', async () => {
    const storage = memoryStorage()

    const first = fakeSandbox([
      [
        { type: 'thread', vendorThreadId: 'thr_member' },
        { type: 'turn_done', status: 'completed', text: 'built' },
      ],
    ])

    await runVendorTurn(
      deps(first.sandbox, { storage, member: { threadId: 'task_1' } }),
      args({ instructions: 'You are Codex.', run: { ...args().run, threadId: 'task_1' } }),
    )

    const second = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'fixed' }]])

    await runVendorTurn(
      deps(second.sandbox, { storage, member: { threadId: 'task_2' }, newRunKey: () => 'key2' }),
      args({ instructions: 'You are Codex.', run: { ...args().run, threadId: 'task_2' } }),
    )

    // Asked for in the same words, it is a task of its own all the same.
    expect(second.started[0]?.request).toMatchObject({
      prompt: 'Add a README',
      vendorThreadId: 'thr_member',
    })
  })

  test('a second task for a busy member runs in a conversation of its own', async () => {
    const storage = memoryStorage()

    // task_1 is mid-turn on the member conversation.
    await storage.put('shuttle:vendor:codex:member', {
      vendorThreadId: 'thr_member',
      pending: { runKey: 'run_1_busy', offset: 0, owner: 'task_1' },
    })

    const parallel = fakeSandbox([
      [
        { type: 'thread', vendorThreadId: 'thr_side' },
        { type: 'turn_done', status: 'completed', text: 'side task done' },
      ],
    ])

    const result = await runVendorTurn(
      deps(parallel.sandbox, { storage, member: { threadId: 'task_2' } }),
      args(),
    )

    expect(result.message.content).toBe('side task done')
    expect(parallel.started[0]?.request).not.toHaveProperty('vendorThreadId')

    // The busy conversation is untouched, and still belongs to task_1.
    expect(storage.values.get('shuttle:vendor:codex:member')).toEqual({
      vendorThreadId: 'thr_member',
      pending: { runKey: 'run_1_busy', offset: 0, owner: 'task_1' },
    })
  })

  test('a member conversation left behind by a dead turn is taken over', async () => {
    const storage = memoryStorage()

    await storage.put('shuttle:vendor:codex:member', {
      vendorThreadId: 'thr_member',
      pending: { runKey: 'run_1_dead', offset: 0, owner: 'task_1' },
    })

    const next = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'carried on' }]])

    next.sandbox.agentRunState = async (runKey) => ({
      state: runKey === 'run_1_dead' ? 'exited' : 'running',
    })

    await runVendorTurn(deps(next.sandbox, { storage, member: { threadId: 'task_2' } }), args())

    expect(next.started[0]?.request).toMatchObject({ vendorThreadId: 'thr_member' })
    expect(next.started[0]?.runKey).toBe('run_1_key')
  })

  test('a failed turn comes back as a message that says why and how to fix sign-in', async () => {
    const { sandbox } = fakeSandbox([
      [{ type: 'turn_done', status: 'failed', text: '', error: '401 Unauthorized' }],
    ])

    const result = await runVendorTurn(deps(sandbox), args())

    expect(result.message.content).toBe(
      'Codex could not finish this turn: 401 Unauthorized. Connect Codex under Connections, then send your message again.',
    )
  })

  test('an agent that dies without a final event ends the turn as failed', async () => {
    const { sandbox } = fakeSandbox([])
    const result = await runVendorTurn(deps(sandbox), args())

    expect(result.message.content).toContain('stopped without finishing')
  })

  test('stopping the turn interrupts the agent', async () => {
    const controller = new AbortController()
    const { sandbox, stopped } = fakeSandbox([[{ type: 'text_delta', delta: 'working' }], [], []])

    const pending = runVendorTurn(
      deps(sandbox, {
        sleep: async () => {
          controller.abort()
        },
      }),
      args({ signal: controller.signal }),
    )

    expect(pending).rejects.toThrow('Aborted')
    await pending.catch(() => {})
    expect(stopped).toEqual(['run_1_key'])
  })

  test('a turn stopped before the agent took its prompt sends it again with the next message', async () => {
    const storage = memoryStorage()
    const controller = new AbortController()
    const early = fakeSandbox([[{ type: 'thread', vendorThreadId: 'thr_1' }], [], []])

    await runVendorTurn(
      deps(early.sandbox, {
        storage,
        sleep: async () => {
          controller.abort()
        },
      }),
      args({
        signal: controller.signal,
        messages: [{ role: 'user', content: 'Add a phone number to the form.' }],
      }),
    ).catch(() => {})

    const after = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    const messages = [
      { role: 'user' as const, content: 'Add a phone number to the form.' },
      { role: 'user' as const, content: 'ok carry on, and ask for their name too' },
    ]

    await runVendorTurn(deps(after.sandbox, { storage }), args({ messages }))

    expect(after.started[0]?.request).toHaveProperty(
      'prompt',
      'Add a phone number to the form.\n\nok carry on, and ask for their name too',
    )

    // It took that prompt, so the next has only what is new.
    const later = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(later.sandbox, { storage }),
      args({
        messages: [
          ...messages,
          { role: 'assistant', content: 'ok' },
          { role: 'user', content: 'Thanks. Make it green.' },
        ],
      }),
    )

    expect(later.started[0]?.request).toHaveProperty('prompt', 'Thanks. Make it green.')
  })

  test('the same words sent again are sent to the agent again', async () => {
    const storage = memoryStorage()

    const say = async (messages: LlmCompleteArgs['messages']) => {
      const ran = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

      await runVendorTurn(deps(ran.sandbox, { storage }), args({ messages }))

      return ran.started[0]?.request
    }

    const messages: LlmCompleteArgs['messages'] = [
      { role: 'user', content: 'Build a booking page' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'continue', messageId: 'm1' },
    ]

    expect(await say(messages)).toHaveProperty('prompt', 'continue')

    messages.push(
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'continue', messageId: 'm2' },
    )

    expect(await say(messages)).toHaveProperty('prompt', 'continue')

    messages.push(
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'Ship it', messageId: 'm3' },
    )

    expect(await say(messages)).toHaveProperty('prompt', 'Ship it')
  })

  test('the same words sent again after a turn stopped at once are both sent', async () => {
    const storage = memoryStorage()
    const first = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    const messages: LlmCompleteArgs['messages'] = [
      { role: 'user', content: 'continue', messageId: 'm1' },
    ]

    await runVendorTurn(deps(first.sandbox, { storage }), args({ messages }))

    const controller = new AbortController()
    const stopped = fakeSandbox([[], [], []])

    messages.push(
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'continue', messageId: 'm2' },
    )

    await runVendorTurn(
      deps(stopped.sandbox, {
        storage,
        sleep: async () => {
          controller.abort()
        },
      }),
      args({ signal: controller.signal, messages }),
    ).catch(() => {})

    expect(stopped.started[0]?.request).toHaveProperty('prompt', 'continue')

    const after = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    messages.push({ role: 'user', content: 'continue', messageId: 'm3' })

    await runVendorTurn(deps(after.sandbox, { storage }), args({ messages }))

    // The stopped one never reached the agent. The first did, and is not sent again.
    expect(after.started[0]?.request).toHaveProperty('prompt', 'continue\n\ncontinue')
  })

  test('a conversation stored before messages had marks is sent a repeated message', async () => {
    const storage = memoryStorage()

    await runVendorTurn(
      deps(fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]]).sandbox, {
        storage,
      }),
      args({ messages: [{ role: 'user', content: 'continue', messageId: 'm1' }] }),
    )

    const [key = ''] = storage.values.keys()

    // As it was stored: a hash of the text alone.
    await storage.put(key, { vendorThreadId: 'thr_1', promptedThrough: 'e256ee8e7aff6957' })

    const next = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(next.sandbox, { storage }),
      args({
        messages: [
          { role: 'user', content: 'continue', messageId: 'm1' },
          { role: 'assistant', content: 'ok' },
          { role: 'user', content: 'continue', messageId: 'm2' },
        ],
      }),
    )

    expect(next.started[0]?.request).toMatchObject({ prompt: 'continue', vendorThreadId: 'thr_1' })
    expect(storage.values.get(key)).toMatchObject({ promptedThrough: 'id:m2' })
  })

  test('an agent is told what was said before, for when its own conversation is gone', async () => {
    const storage = memoryStorage()

    const first = fakeSandbox([
      [
        { type: 'thread', vendorThreadId: 'thr_1' },
        { type: 'turn_done', status: 'completed', text: 'Added it.' },
      ],
    ])

    const asked = { role: 'user' as const, content: 'Add a price box.' }

    await runVendorTurn(deps(first.sandbox, { storage }), args({ messages: [asked] }))
    expect(first.started[0]?.request).not.toHaveProperty('recap')

    const next = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(next.sandbox, { storage }),
      args({
        messages: [
          asked,
          { role: 'assistant', content: 'Added it.' },
          { role: 'user', content: 'Put it live.' },
        ],
      }),
    )

    expect(next.started[0]?.request).toMatchObject({
      prompt: 'Put it live.',
      vendorThreadId: 'thr_1',
      recap: recapOf([asked, { role: 'assistant', content: 'Added it.' }]),
    })
  })

  test('a first turn that failed before the agent took its prompt sends it again', async () => {
    const storage = memoryStorage()

    const failed = fakeSandbox([
      [{ type: 'turn_done', status: 'failed', text: '', error: '401 unauthorized' }],
    ])

    const first = { role: 'user' as const, content: 'Add a phone number to the form.' }

    const result = await runVendorTurn(
      deps(failed.sandbox, { storage }),
      args({ messages: [first] }),
    )

    const after = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(after.sandbox, { storage }),
      args({ messages: [first, result.message, { role: 'user', content: 'Connected. Go on.' }] }),
    )

    expect(after.started[0]?.request).toHaveProperty(
      'prompt',
      'Add a phone number to the form.\n\nConnected. Go on.',
    )
  })

  test('an agent new to the session is not sent what another answered when its first turn fails', async () => {
    const storage = memoryStorage()

    const failed = fakeSandbox([
      [{ type: 'turn_done', status: 'failed', text: '', error: '401 unauthorized' }],
    ])

    const messages = [
      { role: 'user' as const, content: 'Build a booking page.' },
      { role: 'assistant' as const, content: 'Built it.' },
      { role: 'user' as const, content: 'Add a phone number.' },
    ]

    const result = await runVendorTurn(deps(failed.sandbox, { storage }), args({ messages }))
    const after = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(after.sandbox, { storage }),
      args({ messages: [...messages, result.message, { role: 'user', content: 'Go on.' }] }),
    )

    expect(after.started[0]?.request).toMatchObject({
      prompt: 'Add a phone number.\n\nGo on.',
      recap: recapOf([...messages.slice(0, 2), result.message]),
    })
  })

  test('a message taken mid-run is not sent again when the next turn is stopped at once', async () => {
    const storage = memoryStorage()

    const first = fakeSandbox([
      [
        { type: 'thread', vendorThreadId: 'thr_1' },
        { type: 'steer_delivered', messageId: 'm2' },
        { type: 'turn_done', status: 'completed', text: 'Both done.' },
      ],
    ])

    const messages = [
      { role: 'user' as const, content: 'Rename the button' },
      { role: 'user' as const, content: 'And the link', messageId: 'm2' },
    ]

    await runVendorTurn(deps(first.sandbox, { storage }), args({ messages: messages.slice(0, 1) }))

    const next = [
      ...messages,
      { role: 'assistant' as const, content: 'Both done.' },
      { role: 'user' as const, content: 'Make it green' },
    ]

    const controller = new AbortController()
    const stopped = fakeSandbox([[], [], []])

    await runVendorTurn(
      deps(stopped.sandbox, {
        storage,
        sleep: async () => {
          controller.abort()
        },
      }),
      args({ signal: controller.signal, messages: next }),
    ).catch(() => {})

    const after = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(after.sandbox, { storage }),
      args({ messages: [...next, { role: 'user', content: 'Go on' }] }),
    )

    expect(after.started[0]?.request).toHaveProperty('prompt', 'Make it green\n\nGo on')
  })

  test('stores the sign-in again only when the agent refreshed it', async () => {
    const page: BridgeEventBody[][] = [[{ type: 'turn_done', status: 'completed', text: 'x' }]]

    const unchanged = deps(fakeSandbox(page, { '.codex/auth.json': 'b2xk' }).sandbox)

    await runVendorTurn(unchanged, args())
    expect(unchanged.saved).toEqual([])

    const refreshed = deps(fakeSandbox(page, { '.codex/auth.json': 'bmV3' }).sandbox)

    await runVendorTurn(refreshed, args())
    expect(refreshed.saved).toEqual([{ files: { '.codex/auth.json': 'bmV3' } }])
  })
})

/**
 * A sandbox shared by several people's sessions, as a container sandbox is: one home directory,
 * plus a home of its own for each run that asks for one. Sign-in files are placed in, read back
 * from and removed from whichever home a call names.
 */
function sharedSandbox(left: Readonly<Record<string, string>> = {}) {
  const run = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'Done.' }]])
  const home = new Map(Object.entries(left))
  const homes = new Map<string, Map<string, string>>()
  const removed: string[] = []

  const homeOf = (runKey: string | undefined) => {
    if (runKey === undefined) {
      return home
    }

    const own = homes.get(runKey) ?? new Map<string, string>()

    homes.set(runKey, own)
    return own
  }

  const sandbox: VendorTurnDeps['sandbox'] = {
    ...run.sandbox,
    startAgentRun: async (input) => {
      const into = homeOf(input.ownHome === true ? input.runKey : undefined)

      for (const [path, content] of Object.entries(input.files ?? {})) {
        into.set(path, content)
      }

      return run.sandbox.startAgentRun(input)
    },
    collectAgentFiles: async (paths, ownHomeOf) => {
      const from =
        ownHomeOf === undefined ? home : (homes.get(ownHomeOf) ?? new Map<string, string>())

      return {
        files: Object.fromEntries(
          paths.flatMap((path) => {
            const content = from.get(path)

            return content === undefined ? [] : [[path, content]]
          }),
        ),
      }
    },
    removeAgentHome: async (runKey) => {
      removed.push(runKey)
      homes.delete(runKey)
      return { ok: true }
    },
  }

  return {
    ...run,
    sandbox,
    removed,
    home: () => Object.fromEntries(home),
    homeOf: (runKey: string) => Object.fromEntries(homes.get(runKey) ?? []),
  }
}

describe('runVendorTurn in a shared sandbox', () => {
  const ALICE = { '.codex/auth.json': 'YWxpY2U=' }
  const BOB = { '.codex/auth.json': 'Ym9i' }

  test("work for someone with no sign-in never runs on the last person's files", async () => {
    // Alice's turn ran here before, and her sign-in is still in the home directory.
    const run = sharedSandbox(ALICE)
    const forBob = deps(run.sandbox, { billedTo: 'bob', credentials: connected(null) })

    const result = await runVendorTurn(forBob, args())

    expect(run.started).toEqual([])
    expect(result.message.content).toContain('not connected')
    expect(forBob.saved).toEqual([])
  })

  test('a turn runs in a home of its own and removes it', async () => {
    const run = sharedSandbox({ '.codex/auth.json': 'c3RhbGU=' })
    const saved: CredentialPayload[] = []

    await runVendorTurn(
      deps(run.sandbox, {
        billedTo: 'alice',
        credentials: {
          get: async () => ({ files: ALICE }),
          put: async (_harness, payload) => {
            saved.push(payload)
          },
        },
      }),
      args(),
    )

    expect(run.started[0]?.ownHome).toBe(true)
    expect(run.started[0]?.files).toEqual(ALICE)
    // What was already in the sandbox's home is not touched, and never read.
    expect(run.home()).toEqual({ '.codex/auth.json': 'c3RhbGU=' })
    expect(saved).toEqual([])
    expect(run.removed).toEqual(['run_1_key'])
    expect(run.homeOf('run_1_key')).toEqual({})
  })

  test("two people's turns at once each keep only their own sign-in", async () => {
    const run = sharedSandbox()
    const finished = new Set<string>()
    const sawAtEnd: Record<string, Record<string, string>> = {}
    const saved = { alice: new Array<CredentialPayload>(), bob: new Array<CredentialPayload>() }
    let seq = 0

    const sandbox: VendorTurnDeps['sandbox'] = {
      ...run.sandbox,
      readAgentEvents: async (runKey, offset) => {
        if (!finished.has(runKey) || offset > 0) {
          return { events: [], offset, done: false }
        }

        // Each agent refreshed its sign-in where it runs.
        const refreshed = runKey.endsWith('alice') ? 'YWxpY2Uy' : 'Ym9iMg=='
        const turnSandbox = run.sandbox
        const own = await turnSandbox.collectAgentFiles(['.codex/auth.json'], runKey)

        sawAtEnd[runKey] = own.files

        await turnSandbox.startAgentRun({
          runKey,
          mode: 'turn',
          request: { harness: 'codex', prompt: '', cwd: '/' },
          ownHome: true,
          files: { '.codex/auth.json': refreshed },
        })

        seq += 1

        return {
          events: [{ type: 'turn_done', status: 'completed', text: 'ok', seq, at: seq }],
          offset: 1,
          done: true,
        }
      },
      agentRunState: async () => ({ state: 'running' }),
    }

    const turnFor = (who: 'alice' | 'bob', files: Record<string, string>) =>
      runVendorTurn(
        deps(sandbox, {
          billedTo: who,
          runId: `run ${who}`,
          newRunKey: () => who,
          sleep: async () => {
            await Bun.sleep(1)
          },
          credentials: {
            get: async () => ({ files }),
            put: async (_harness, payload) => {
              saved[who].push(payload)
            },
          },
        }),
        args(),
      )

    const alice = turnFor('alice', ALICE)

    await Bun.sleep(5)

    const bob = turnFor('bob', BOB)

    await Bun.sleep(5)
    finished.add('run_alice_alice')
    await alice

    // Bob's agent is still working on his own sign-in after Alice's turn is over.
    expect(run.homeOf('run_bob_bob')).toEqual(BOB)

    finished.add('run_bob_bob')
    await bob

    expect(sawAtEnd).toEqual({ run_alice_alice: ALICE, run_bob_bob: BOB })

    expect(saved).toEqual({
      alice: [{ files: { '.codex/auth.json': 'YWxpY2Uy' } }],
      bob: [{ files: { '.codex/auth.json': 'Ym9iMg==' } }],
    })

    expect(run.removed.toSorted()).toEqual(['run_alice_alice', 'run_bob_bob'])
  })

  test('a turn on keys runs in a home of its own and never reads a sign-in back', async () => {
    const run = sharedSandbox(ALICE)
    let collected = 0

    const forBob = deps(
      {
        ...run.sandbox,
        collectAgentFiles: async (paths, ownHomeOf) => {
          collected += 1
          return run.sandbox.collectAgentFiles(paths, ownHomeOf)
        },
      },
      { billedTo: 'bob', credentials: connected({ env: { OPENAI_API_KEY: 'bobs-key' } }) },
    )

    await runVendorTurn(forBob, args())

    expect(run.started).toHaveLength(1)
    expect(run.started[0]?.ownHome).toBe(true)
    expect(run.started[0]?.files).toBeUndefined()
    expect(collected).toBe(0)
    expect(run.removed).toEqual(['run_1_key'])
  })

  test('a reading that fails part way leaves the agent working, in its home, for the retry', async () => {
    const run = sharedSandbox()
    const storage = memoryStorage()

    const broken: VendorTurnDeps['sandbox'] = {
      ...run.sandbox,
      readAgentEvents: async () => {
        throw new Error('the sandbox went away')
      },
    }

    const turn = runVendorTurn(
      deps(broken, { credentials: connected({ files: ALICE }), storage }),
      args(),
    )

    expect(turn).rejects.toThrow('the sandbox went away')
    await turn.catch(() => {})
    expect(run.stopped).toEqual([])
    expect(run.removed).toEqual([])
    expect(run.homeOf('run_1_key')).toEqual(ALICE)

    // The retry rejoins the same run, and the home goes once it is over.
    await runVendorTurn(
      deps(run.sandbox, { credentials: connected({ files: ALICE }), storage }),
      args(),
    )

    expect(run.started).toHaveLength(1)
    expect(run.removed).toEqual(['run_1_key'])
  })

  test('a stopped turn stops its agent, forgets the run, and removes its home', async () => {
    const run = sharedSandbox()
    const storage = memoryStorage()
    const stop = new AbortController()

    const broken: VendorTurnDeps['sandbox'] = {
      ...run.sandbox,
      readAgentEvents: async () => {
        stop.abort()
        throw new Error('the sandbox went away')
      },
    }

    const turn = runVendorTurn(
      deps(broken, { credentials: connected({ files: ALICE }), storage }),
      { ...args(), signal: stop.signal },
    )

    await turn.catch(() => {})
    expect(run.stopped).toEqual(['run_1_key'])
    expect(run.removed).toEqual(['run_1_key'])

    expect(
      [...storage.values.values()].some((value) => JSON.stringify(value).includes('pending')),
    ).toBe(false)
  })

  test('homes left behind are swept before an agent starts in its own home', async () => {
    const run = sharedSandbox()

    await runVendorTurn(deps(run.sandbox, { credentials: connected({ files: ALICE }) }), args())

    expect(run.swept()).toBe(1)
  })

  test('the home goes when the agent fails to start after its sign-in was placed', async () => {
    const run = sharedSandbox()

    const broken: VendorTurnDeps['sandbox'] = {
      ...run.sandbox,
      startAgentRun: async (input) => {
        await run.sandbox.startAgentRun(input)
        throw new Error('could not start the agent')
      },
    }

    const turn = runVendorTurn(deps(broken, { credentials: connected({ files: ALICE }) }), args())

    expect(turn).rejects.toThrow('could not start the agent')
    await turn.catch(() => {})
    expect(run.removed).toEqual(['run_1_key'])
    expect(run.homeOf('run_1_key')).toEqual({})
  })

  test('an agent that signs in with no files runs in the sandbox as it is', async () => {
    const run = sharedSandbox()

    await runVendorTurn(
      deps(run.sandbox, { harness: 'acp:custom', credentials: connected(null) }),
      args(),
    )

    expect(run.started).toHaveLength(1)
    expect(run.started[0]?.ownHome).toBeUndefined()
    expect(run.removed).toEqual([])
  })
})

/** The vendor conversation a run asked its agent to continue, if it asked for one. */
function continuedConversation(run: ReturnType<typeof fakeSandbox>): string | undefined {
  return run.started[0]?.mode === 'turn' ? run.started[0].request.vendorThreadId : undefined
}

describe("runVendorTurn in a person's own sandbox", () => {
  const done: BridgeEventBody[][] = [
    [{ type: 'thread', vendorThreadId: 'thr_1' }],
    [
      { type: 'message', text: 'Done.' },
      { type: 'turn_done', status: 'completed', text: 'Done.' },
    ],
  ]

  test('the sign-in is neither placed before the turn nor read back after it', async () => {
    let collected = 0
    const { sandbox, started } = fakeSandbox(done, { '.codex/auth.json': 'cmVmcmVzaGVk' })

    const turn = deps(
      {
        ...sandbox,
        collectAgentFiles: async (paths) => {
          collected += 1
          return sandbox.collectAgentFiles(paths)
        },
      },
      // Connected is recorded with no secret in it.
      { signInStaysInSandbox: true, billedTo: 'alice', credentials: connected({}) },
    )

    await runVendorTurn(turn, args())

    expect(started).toHaveLength(1)
    expect(started[0]?.files).toBeUndefined()
    expect(collected).toBe(0)
    expect(turn.saved).toEqual([])
  })

  test("a turn on an organization's keys never reads the sandbox's sign-in files back", async () => {
    let collected = 0
    const { sandbox } = fakeSandbox(done, { '.codex/auth.json': 'cmVmcmVzaGVk' })

    const turn = deps(
      {
        ...sandbox,
        collectAgentFiles: async (paths) => {
          collected += 1
          return sandbox.collectAgentFiles(paths)
        },
      },
      {
        credentials: {
          get: async () => ({ env: { OPENAI_API_KEY: 'organization-key' } }),
          put: async () => {},
          keepsSignIn: false,
        },
      },
    )

    await runVendorTurn(turn, args())

    expect(collected).toBe(0)
    expect(turn.saved).toEqual([])
  })

  test('work for someone who has not connected the agent stops and says so', async () => {
    const { sandbox, started } = fakeSandbox(done)

    const result = await runVendorTurn(
      deps(sandbox, { signInStaysInSandbox: true, billedTo: 'bob', credentials: connected(null) }),
      args(),
    )

    expect(started).toEqual([])
    expect(result.message.content).toContain('not connected')
  })

  test('connected elsewhere but not signed in where the turn runs stops and says where', async () => {
    const { sandbox, started } = fakeSandbox(done)

    const result = await runVendorTurn(
      deps(sandbox, {
        signInStaysInSandbox: true,
        billedTo: 'alice',
        // Connected in the cloud, so the record exists, but this machine has no sign-in.
        credentials: connected({}),
        signInPresent: async () => false,
        onMachine: true,
      }),
      args(),
    )

    expect(started).toEqual([])
    expect(result.message.content).toContain('not signed in on this machine')
  })

  test('a sign-in present where the turn runs lets the turn start', async () => {
    const { sandbox, started } = fakeSandbox(done)

    await runVendorTurn(
      deps(sandbox, {
        signInStaysInSandbox: true,
        billedTo: 'alice',
        credentials: connected({}),
        signInPresent: async () => true,
        onMachine: true,
      }),
      args(),
    )

    expect(started).toHaveLength(1)
  })

  test('on a machine the sign-in file is what counts, with nothing recorded', async () => {
    const { sandbox, started } = fakeSandbox(done)

    await runVendorTurn(
      deps(sandbox, {
        signInStaysInSandbox: true,
        billedTo: 'alice',
        credentials: connected(null),
        signInPresent: async () => true,
        onMachine: true,
      }),
      args(),
    )

    expect(started).toHaveLength(1)
  })

  test('each person continues their own vendor conversation', async () => {
    const storage = memoryStorage()
    const forAlice = fakeSandbox(done)
    const forBob = fakeSandbox(done)
    const again = fakeSandbox(done)
    const own = { signInStaysInSandbox: true, credentials: connected({}), storage }

    await runVendorTurn(deps(forAlice.sandbox, { ...own, billedTo: 'alice' }), args())
    await runVendorTurn(deps(forBob.sandbox, { ...own, billedTo: 'bob' }), args())
    await runVendorTurn(deps(again.sandbox, { ...own, billedTo: 'alice' }), args())

    // Bob's sandbox has no record of the conversation Alice's agent started.
    expect(continuedConversation(forBob)).toBeUndefined()
    expect(continuedConversation(again)).toBe('thr_1')
  })
})

/** The conversation once the proposal's call ended with `content`. */
const settledWith = (id: string, content: JsonObject): LlmCompleteArgs['messages'] => [
  { role: 'user', content: 'Add a note to both' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: `vendor_pr_${id}`, name: 'propose_pull_request', arguments: {} }],
  },
  { role: 'tool', toolCallId: `vendor_pr_${id}`, content: JSON.stringify(content) },
]

const idsOf = (result: { readonly toolCalls?: readonly { readonly id: string }[] }) =>
  result.toolCalls?.map((call) => call.id)

describe('pull requests from a vendor agent', () => {
  const proposeTool = defineTool({
    name: 'propose_pull_request',
    description: 'Propose a pull request.',
    input: z.object({}),
    handler: async () => ({}),
  })

  const proposed: BridgeEventBody[][] = [
    [
      { type: 'message', text: 'Done. The PR is waiting for your approval.' },
      {
        type: 'pr_proposed',
        id: 'p1',
        title: 'Support attachments in the first message',
        body: 'Adds the picker.',
        draft: true,
      },
      {
        type: 'turn_done',
        status: 'completed',
        text: 'Done. The PR is waiting for your approval.',
      },
    ],
  ]

  test("the agent gets Shuttle's tool and its instructions where the session can publish", async () => {
    const { sandbox, started } = fakeSandbox([
      [{ type: 'turn_done', status: 'completed', text: 'ok' }],
    ])

    await runVendorTurn(deps(sandbox), args({ tools: [proposeTool] }))

    const request = started[0]?.mode === 'turn' ? started[0].request : undefined

    expect(request?.shuttleTools).toEqual({ proposePullRequest: true, browser: true })
    expect(request?.instructions).toContain(PULL_REQUEST_INSTRUCTIONS)
  })

  test("an agent is told the session's skills, and nothing of skills when there are none", async () => {
    const withSkills = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])
    const without = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn({ ...deps(withSkills.sandbox), harness: 'codex', skills: SKILLS }, args())
    await runVendorTurn({ ...deps(without.sandbox), harness: 'codex', skills: [] }, args())

    const told = withSkills.started[0]?.mode === 'turn' ? withSkills.started[0].request : undefined
    const untold = without.started[0]?.mode === 'turn' ? without.started[0].request : undefined

    expect(told?.instructions).toEndWith(skillsInstructions(SKILLS))
    expect(told?.instructions).toContain('- house:style: How this team writes code.')
    expect(told?.plugins).toBeUndefined()
    expect(untold?.instructions).not.toContain('skills')
  })

  test('an agent that loads plugins is given the bundles, and only pointed at the index', async () => {
    const withSkills = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])
    const without = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      { ...deps(withSkills.sandbox), harness: 'claude-code', skills: SKILLS },
      args(),
    )

    await runVendorTurn({ ...deps(without.sandbox), harness: 'claude-code' }, args())

    const told = withSkills.started[0]?.mode === 'turn' ? withSkills.started[0].request : undefined
    const untold = without.started[0]?.mode === 'turn' ? without.started[0].request : undefined

    expect(told?.plugins).toEqual([`${skillsRoot(deps(withSkills.sandbox).runId)}/house`])
    expect(told?.instructions).toEndWith(skillsInstructions(SKILLS, { loaded: true }))
    expect(told?.instructions).not.toContain('How this team writes code.')
    expect(untold?.plugins).toBeUndefined()
    expect(untold?.instructions).not.toContain('skills')
  })

  test('without a repository to publish to, the agent gets neither', async () => {
    const { sandbox, started } = fakeSandbox([
      [{ type: 'turn_done', status: 'completed', text: 'ok' }],
    ])

    await runVendorTurn(deps(sandbox), args())

    const request = started[0]?.mode === 'turn' ? started[0].request : undefined

    expect(request?.shuttleTools).toEqual({ proposePullRequest: false, browser: true })
    expect(request?.instructions).not.toContain('propose_pull_request')
  })

  test('an agent a team declared by its instructions is given them, ahead of the standing ones', async () => {
    const declared = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])
    const wrapped = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])
    const own = 'You are the engineer of this session.'

    await runVendorTurn(
      { ...deps(declared.sandbox), agentInstructions: own },
      args({ instructions: own }),
    )

    await runVendorTurn(deps(wrapped.sandbox), args({ instructions: own }))

    const told = declared.started[0]?.mode === 'turn' ? declared.started[0].request : undefined
    const untold = wrapped.started[0]?.mode === 'turn' ? wrapped.started[0].request : undefined

    expect(told?.instructions).toStartWith(`${own}\n${SANDBOX_INSTRUCTIONS}`)
    // An agent built from a ready definition is sent what it always was.
    expect(untold?.instructions).toStartWith(SANDBOX_INSTRUCTIONS)
    expect(untold?.instructions).not.toContain(own)
  })

  test('a host without a Browser tab gives the agent no browser tool to call', async () => {
    const { sandbox, started } = fakeSandbox([
      [{ type: 'turn_done', status: 'completed', text: 'ok' }],
    ])

    await runVendorTurn({ ...deps(sandbox), browser: false }, args())

    const request = started[0]?.mode === 'turn' ? started[0].request : undefined

    expect(request?.shuttleTools).toBeUndefined()
    expect(request?.instructions).not.toContain('inspect_browser')
  })

  test("a proposal becomes the lead's own propose_pull_request call", async () => {
    const { sandbox } = fakeSandbox(proposed)
    const result = await runVendorTurn(deps(sandbox), args({ tools: [proposeTool] }))

    expect(result.message.content).toBe('Done. The PR is waiting for your approval.')

    expect(result.toolCalls).toEqual([
      {
        id: 'vendor_pr_p1',
        name: 'propose_pull_request',
        arguments: {
          title: 'Support attachments in the first message',
          body: 'Adds the picker.',
          draft: true,
        },
      },
    ])

    expect(result.message.toolCalls).toEqual(result.toolCalls)
  })

  const twoRepositories: BridgeEventBody[][] = [
    [
      { type: 'pr_proposed', id: 'p1', title: 'Notes', body: '', draft: true, repo: 'app' },
      { type: 'pr_proposed', id: 'p2', title: 'Notes', body: '', draft: true, repo: 'docs' },
      // Said again for the first: it replaces what was proposed for it.
      { type: 'pr_proposed', id: 'p3', title: 'Better notes', body: '', draft: true, repo: 'app' },
      { type: 'turn_done', status: 'completed', text: 'Both are proposed.' },
    ],
  ]

  test('one for each repository is published in turn', async () => {
    const storage = memoryStorage()
    const tools = [proposeTool]

    const first = await runVendorTurn(
      deps(fakeSandbox(twoRepositories).sandbox, { storage }),
      args({ tools }),
    )

    expect(idsOf(first)).toEqual(['vendor_pr_p2'])

    const quiet = fakeSandbox([])
    const messages = settledWith('p2', { message: 'The user discarded it' })
    const second = await runVendorTurn(deps(quiet.sandbox, { storage }), args({ tools, messages }))

    expect(idsOf(second)).toEqual(['vendor_pr_p3'])
    expect(second.toolCalls?.[0]?.arguments).toMatchObject({ title: 'Better notes', repo: 'app' })

    // The same call made again, as after a restart that lost its result, says the same.
    const again = await runVendorTurn(deps(quiet.sandbox, { storage }), args({ tools, messages }))

    expect(idsOf(again)).toEqual(['vendor_pr_p3'])

    const last = await runVendorTurn(
      deps(quiet.sandbox, { storage }),
      args({ tools, messages: settledWith('p3', { error: 'branch protected' }) }),
    )

    expect(last.toolCalls).toBeUndefined()
    expect(quiet.started).toEqual([])
  })

  test('one still waiting for its turn outlives a message sent before it', async () => {
    const storage = memoryStorage()
    const tools = [proposeTool]

    await runVendorTurn(
      deps(fakeSandbox(twoRepositories).sandbox, { storage }),
      args({ tools, messages: [{ role: 'user', content: 'Add a note to both' }] }),
    )

    const next = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'Hello.' }]])

    const result = await runVendorTurn(
      deps(next.sandbox, { storage }),
      args({
        tools,
        messages: [
          ...settledWith('p2', { pulls: [] }),
          { role: 'user', content: 'How is it going?' },
        ],
      }),
    )

    expect(next.started).toHaveLength(1)
    expect(idsOf(result)).toEqual(['vendor_pr_p3'])
  })

  test('one made before the turn lost its run is still there when the turn rejoins it', async () => {
    const storage = memoryStorage()
    const lost = fakeSandbox([twoRepositories[0]?.slice(0, 1) ?? []])
    let reads = 0

    await runVendorTurn(
      deps(
        {
          ...lost.sandbox,
          readAgentEvents: async (...asked) => {
            reads += 1

            if (reads > 1) {
              throw new Error('the sandbox is unreachable')
            }

            return lost.sandbox.readAgentEvents(...asked)
          },
        },
        { storage },
      ),
      args({ tools: [proposeTool] }),
    ).then(
      () => expect.unreachable(),
      () => {},
    )

    const rejoined = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'Done.' }]])

    const result = await runVendorTurn(
      deps(rejoined.sandbox, { storage }),
      args({ tools: [proposeTool] }),
    )

    expect(rejoined.started).toEqual([])
    expect(idsOf(result)).toEqual(['vendor_pr_p1'])
  })

  test("a team member's proposal is not handed on: the lead proposes for the team", async () => {
    const { sandbox } = fakeSandbox(proposed)

    const result = await runVendorTurn(
      deps(sandbox, { member: { threadId: 'member-1' } }),
      args({ tools: [proposeTool] }),
    )

    expect(result.toolCalls).toBeUndefined()
  })

  test('once published, the turn ends without the agent, and its next prompt says how it went', async () => {
    const storage = memoryStorage()
    const first = fakeSandbox(proposed)

    await runVendorTurn(deps(first.sandbox, { storage }), args({ tools: [proposeTool] }))

    const published = fakeSandbox([])

    const settled = await runVendorTurn(
      deps(published.sandbox, { storage }),
      args({
        tools: [proposeTool],
        messages: [
          { role: 'user', content: 'could you create a PR?' },
          {
            role: 'assistant',
            content: 'Done.',
            toolCalls: [{ id: 'vendor_pr_p1', name: 'propose_pull_request', arguments: {} }],
          },
          {
            role: 'tool',
            toolCallId: 'vendor_pr_p1',
            content: JSON.stringify({
              approvalId: 'pr_publish_1',
              pulls: [
                {
                  fullName: 'acme/app',
                  number: 12,
                  url: 'https://github.com/acme/app/pull/12',
                  draft: true,
                  outcome: 'opened',
                },
              ],
            }),
          },
        ],
      }),
    )

    expect(published.started).toEqual([])
    expect(settled.message.content).toBe('Opened acme/app#12: https://github.com/acme/app/pull/12')

    const next = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(next.sandbox, { storage }),
      args({
        tools: [proposeTool],
        messages: [
          { role: 'assistant', content: 'Opened acme/app#12' },
          { role: 'user', content: 'Thanks, now add a test' },
        ],
      }),
    )

    const prompt = next.started[0]?.mode === 'turn' ? next.started[0].request.prompt : ''

    expect(prompt).toContain('acme/app#12')
    expect(prompt).toContain('Thanks, now add a test')

    // Said once: the turn after that does not repeat it.
    const after = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

    await runVendorTurn(
      deps(after.sandbox, { storage }),
      args({ messages: [{ role: 'user', content: 'And the docs' }] }),
    )

    const again = after.started[0]?.mode === 'turn' ? after.started[0].request.prompt : ''

    expect(again).toBe('And the docs')
  })

  test('a message that came while the agent worked is read once its work is published', async () => {
    const storage = memoryStorage()
    const first = fakeSandbox(proposed)

    await runVendorTurn(
      deps(first.sandbox, { storage }),
      args({ tools: [proposeTool], messages: [{ role: 'user', content: 'Rename the button' }] }),
    )

    const ran = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'Both done' }]])

    const messages = [
      { role: 'user' as const, content: 'Rename the button' },
      // Looms keeps it before the reply of the turn it came in.
      { role: 'user' as const, content: 'And on the other pages', messageId: 'm2' },
      {
        role: 'assistant' as const,
        content: 'Done.',
        toolCalls: [{ id: 'vendor_pr_p1', name: 'propose_pull_request', arguments: {} }],
      },
      {
        role: 'tool' as const,
        toolCallId: 'vendor_pr_p1',
        content: JSON.stringify({ approvalId: 'pr_publish_1', pulls: [] }),
      },
    ]

    const turn = await runVendorTurn(
      deps(ran.sandbox, { storage }),
      args({ tools: [proposeTool], messages }),
    )

    const prompt = ran.started[0]?.mode === 'turn' ? ran.started[0].request.prompt : ''

    expect(prompt).toContain('And on the other pages')
    expect(prompt).not.toContain('Rename the button')
    expect(prompt).toContain('<shuttle_update>')
    expect(turn.message.content).toBe('Both done')

    // Asked again, as after a lost result, it is not read twice.
    const again = fakeSandbox([])

    await runVendorTurn(deps(again.sandbox, { storage }), args({ tools: [proposeTool], messages }))
    expect(again.started).toEqual([])
  })

  test('a message taken mid-run does not start the agent again once its work is published', async () => {
    const storage = memoryStorage()

    const done = { type: 'turn_done', status: 'completed', text: 'ok' } as const
    const first = fakeSandbox([[{ type: 'steer_delivered', messageId: 'm2' }, done]])
    const asked = { role: 'user' as const, content: 'Rename the button' }

    await runVendorTurn(
      deps(first.sandbox, { storage }),
      args({ tools: [proposeTool], messages: [asked] }),
    )

    // Sent before the run began, so the run never took it, and the one after it was.
    const later = [
      asked,
      { role: 'user' as const, content: 'In the header', messageId: 'm1' },
      { role: 'user' as const, content: 'And make it green', messageId: 'm2' },
      { role: 'assistant' as const, content: 'ok' },
    ]

    const second = fakeSandbox(proposed)

    await runVendorTurn(
      deps(second.sandbox, { storage }),
      args({ tools: [proposeTool], messages: later }),
    )

    expect(second.started[0]?.request).toHaveProperty('prompt', 'In the header')

    const third = fakeSandbox([[done]])

    await runVendorTurn(
      deps(third.sandbox, { storage }),
      args({
        tools: [proposeTool],
        messages: [
          ...later,
          {
            role: 'assistant',
            content: 'Done.',
            toolCalls: [{ id: 'vendor_pr_p1', name: 'propose_pull_request', arguments: {} }],
          },
          {
            role: 'tool',
            toolCallId: 'vendor_pr_p1',
            content: JSON.stringify({ approvalId: 'pr_publish_1', pulls: [] }),
          },
        ],
      }),
    )

    expect(third.started).toEqual([])
  })

  test("keeps each person's conversations apart in a session others share", async () => {
    const names: (string | undefined)[] = []

    for (const billedTo of ['alice', 'bob', 'alice']) {
      const ran = fakeSandbox([[{ type: 'turn_done', status: 'completed', text: 'ok' }]])

      await runVendorTurn(deps(ran.sandbox, { billedTo }), args())
      names.push(ran.started[0]?.conversations)
    }

    expect(names[0]).toBeDefined()
    expect(names[2]).toBe(names[0])
    expect(names[1]).not.toBe(names[0])
  })

  test('says what became of a proposal that failed or was discarded', () => {
    expect(
      describeProposalOutcome(JSON.stringify({ approvalId: 'a', error: 'branch protected' }))
        .forPerson,
    ).toContain('branch protected')

    expect(
      describeProposalOutcome(JSON.stringify({ approvalId: 'a', message: 'The user discarded it' }))
        .forAgent,
    ).toContain('discarded')
  })

  test('says which branch was published where there are no pull requests', () => {
    const layer = { layer: 1, branch: 'agent/one', parentBranch: 'main', remoteSha: 'abcdef0123' }

    const published = {
      approvalId: 'a',
      pulls: [],
      repoLabel: 'notes',
      layers: [
        { ...layer, review: { kind: 'branch' }, outcome: 'opened' },
        // A layer below that this publish did not touch.
        { ...layer, branch: 'agent/zero', review: { kind: 'branch' } },
      ],
    }

    const outcome = describeProposalOutcome(JSON.stringify(published))

    expect(outcome.forPerson).toBe('Published the branch `agent/one` of notes at abcdef0.')
    expect(outcome.forAgent).toContain('agent/one')
  })

  test('never shows a person the data of a result it does not know', () => {
    const outcome = describeProposalOutcome(JSON.stringify({ approvalId: 'a', later: true }))

    expect(outcome.forPerson).toBe('The pull request proposal ended.')
    expect(outcome.forAgent).toContain('later')
  })
})

describe('a vendor turn in a session with an environment', () => {
  const SECRET = 'env_s3cr3t_for_the_agent'

  test("the session's values reach the agent's process beside the credential's keys, which win, and are kept nowhere", async () => {
    const { sandbox, started } = fakeSandbox([
      [{ type: 'turn_done', status: 'completed', text: 'Done' }],
    ])

    const storage = memoryStorage()

    await runVendorTurn(
      deps(sandbox, {
        storage,
        credentials: connected({ env: { OPENAI_API_KEY: 'from-credential' } }),
        environmentValues: async () => ({ NPM_TOKEN: SECRET, OPENAI_API_KEY: 'from-session' }),
      }),
      args(),
    )

    expect(started[0]?.env).toEqual({ NPM_TOKEN: SECRET, OPENAI_API_KEY: 'from-credential' })
    expect(JSON.stringify([...storage.values.values()])).not.toContain(SECRET)
  })

  test('a turn with no values and no keys starts with no environment', async () => {
    const { sandbox, started } = fakeSandbox([
      [{ type: 'turn_done', status: 'completed', text: 'Done' }],
    ])

    await runVendorTurn(
      deps(sandbox, { credentials: connected({}), environmentValues: async () => ({}) }),
      args(),
    )

    expect(started[0]?.env).toBeUndefined()
  })
})

/** The request of the one turn a test started. */
function turnRequest(started: readonly AgentRunInput[]): BridgeTurnRequest {
  const [run] = started

  if (run === undefined || run.mode !== 'turn') {
    throw new Error('expected one turn to have started')
  }

  return run.request
}

/** Deps for a turn that can write to the session's log, with what it wrote. */
function recording(sandbox: VendorTurnDeps['sandbox'], overrides: Partial<VendorTurnDeps> = {}) {
  const signals: EventInput[] = []

  return {
    signals,
    deps: deps(sandbox, {
      plan: planStore(undefined),
      signalRun: async (events) => {
        signals.push(...events)
      },
      ...overrides,
    }),
  }
}

/** The plan tool, which the agent that runs a session holds and one answering beside it does not. */
const planTool = createUpdatePlanTool()

/** Arguments for a turn of an agent that holds the plan tool. */
function planning(overrides: Partial<LlmCompleteArgs> = {}): LlmCompleteArgs {
  return args({ tools: [planTool], ...overrides })
}

/** Arguments for a turn that runs on the thread `threadId`, of an agent that holds the plan tool. */
function onThread(threadId: string): LlmCompleteArgs {
  const controller = new AbortController()

  bindTurnThread(controller.signal, threadId)

  return planning({ signal: controller.signal })
}

function steps(count: number, prefix: string): PlanItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    title: `Step ${index}`,
    status: 'pending' as const,
  }))
}

describe("a vendor agent's plan and previews", () => {
  const PLAN_ID = '2f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e'
  const PREVIEW_ID = '3f0e9a52-8c1d-4c1e-9d56-5e0a1b2c3d4e'
  const done: BridgeEventBody = { type: 'turn_done', status: 'completed', text: 'Done.' }

  test('the bridge refuses the plans the session would, so no plan is dropped on the way', () => {
    expect(BRIDGE_PLAN_LIMITS).toEqual(PLAN_LIMITS)
  })

  test('the agent that runs the session is given both tools and told to use them', async () => {
    const { sandbox, started } = fakeSandbox([[done]])

    await runVendorTurn(recording(sandbox).deps, planning())

    const request = turnRequest(started)

    expect(request.shuttleTools).toMatchObject({ updatePlan: true, openPreview: true })
    expect(request.worktree).toBe('/workspace/.wt/run 1')
    expect(request.instructions).toContain(OPEN_PREVIEW_INSTRUCTIONS)
    expect(request.instructions).toContain(UPDATE_PLAN_INSTRUCTIONS)
    expect(request.instructions).not.toContain(PORT_INSTRUCTIONS)
  })

  test('a member of a team opens pages but does not write the plan', async () => {
    const { sandbox, started } = fakeSandbox([
      [
        {
          type: 'plan_updated',
          id: PLAN_ID,
          items: [{ id: 'build', title: 'Build it', status: 'in_progress' }],
        },
        done,
      ],
    ])

    const { deps: member, signals } = recording(sandbox, { member: { threadId: 'thr_member' } })

    // Even one whose agent was declared with the tool.
    await runVendorTurn(member, planning())

    const request = turnRequest(started)

    expect(request.shuttleTools?.openPreview).toBe(true)
    expect(request.shuttleTools?.updatePlan).toBeUndefined()
    expect(request.instructions).not.toContain(UPDATE_PLAN_INSTRUCTIONS)
    // A plan from an agent that was not given the tool is not recorded.
    expect(signals).toEqual([])
  })

  test('an agent that does not hold the plan tool is not given it, and cannot write the plan', async () => {
    const plan = planStore(undefined)
    const given = [{ id: 'design', title: 'Agree the design', status: 'pending' } as const]

    await plan.write({ source: 'host', items: given })

    // As one answering a question beside the work would send, had its harness the tool anyway.
    const { sandbox, started, planAnswers } = fakeSandbox([
      [
        {
          type: 'plan_updated',
          id: PLAN_ID,
          items: [{ id: 'mine', title: 'Something of my own', status: 'in_progress' }],
        },
        done,
      ],
    ])

    const { deps: aside, signals } = recording(sandbox, { plan })

    // Not a member of a team, and holding only the tools it reads the session with.
    await runVendorTurn(aside, args({ tools: [] }))

    const request = turnRequest(started)

    expect(request.shuttleTools?.updatePlan).toBeUndefined()
    expect(request.shuttleTools?.openPreview).toBe(true)
    expect(request.instructions).not.toContain(UPDATE_PLAN_INSTRUCTIONS)
    // The lead's plan is as it was: nothing written, recorded or answered.
    expect(await plan.read()).toMatchObject({ revision: 1, items: given })
    expect(signals).toEqual([])
    expect(planAnswers).toEqual([])
  })

  test('a turn that cannot write to the log is told to name the port instead', async () => {
    const { sandbox, started } = fakeSandbox([[done]])

    await runVendorTurn(deps(sandbox), args())

    expect(turnRequest(started).shuttleTools).toEqual({ proposePullRequest: false, browser: true })
    expect(turnRequest(started).worktree).toBeUndefined()
    expect(turnRequest(started).instructions).toContain(PORT_INSTRUCTIONS)
  })

  test('records each plan as the agent writes it, before the turn ends', async () => {
    const signals: EventInput[] = []
    const atTurnEnd: number[] = []

    const { sandbox } = fakeSandbox([
      [
        {
          type: 'plan_updated',
          id: PLAN_ID,
          items: [
            { id: 'build', title: 'Build it', status: 'in_progress' },
            { id: 'ship', title: 'Ship it', status: 'pending' },
          ],
        },
      ],
      [{ type: 'message', text: 'Building.' }],
      [
        {
          type: 'plan_updated',
          id: PREVIEW_ID,
          items: [
            { id: 'build', title: 'Build it', status: 'completed', detail: 'Tests pass.' },
            { id: 'ship', title: 'Ship it', status: 'in_progress' },
          ],
        },
        done,
      ],
    ])

    const read = sandbox.readAgentEvents

    // How many plans were on the log each time the turn went back for more of the agent's events.
    sandbox.readAgentEvents = async (runKey, offset) => {
      atTurnEnd.push(signals.length)

      return read(runKey, offset)
    }

    await runVendorTurn(
      deps(sandbox, {
        plan: planStore(undefined),
        signalRun: async (events) => {
          signals.push(...events)
        },
      }),
      onThread('thr_lead'),
    )

    // The first plan was recorded before the agent's later events were read.
    expect(atTurnEnd.slice(0, 3)).toEqual([0, 1, 1])

    expect(signals).toEqual([
      {
        type: 'shuttle.plan.updated',
        idempotencyKey: 'shuttle-plan:1',
        payload: {
          items: [
            { id: 'build', title: 'Build it', status: 'in_progress' },
            { id: 'ship', title: 'Ship it', status: 'pending' },
          ],
          by: 'thr_lead',
          source: 'agent',
          revision: 1,
        },
      },
      {
        type: 'shuttle.plan.updated',
        idempotencyKey: 'shuttle-plan:2',
        payload: {
          items: [
            { id: 'build', title: 'Build it', status: 'completed', detail: 'Tests pass.' },
            { id: 'ship', title: 'Ship it', status: 'in_progress' },
          ],
          by: 'thr_lead',
          source: 'agent',
          revision: 2,
        },
      },
    ])
  })

  test("keeps the host's items when the agent leaves them out or renames them", async () => {
    const plan = planStore(undefined)

    await plan.write({
      source: 'host',
      items: [
        { id: 'design', title: 'Agree the design', status: 'pending' },
        { id: 'build', title: 'Build it', status: 'pending' },
      ],
    })

    const { sandbox, planAnswers } = fakeSandbox([
      [
        {
          type: 'plan_updated',
          id: PLAN_ID,
          items: [
            { id: 'build', title: 'Something else', status: 'in_progress' },
            { id: 'tests', title: 'Write the tests', status: 'pending' },
          ],
        },
        done,
      ],
    ])

    const { deps: lead, signals } = recording(sandbox, { plan })

    await runVendorTurn(lead, planning())

    const merged: PlanItem[] = [
      { id: 'design', title: 'Agree the design', status: 'pending' },
      { id: 'build', title: 'Build it', status: 'in_progress' },
      { id: 'tests', title: 'Write the tests', status: 'pending' },
    ]

    expect(signals).toHaveLength(1)

    expect(signals[0]?.payload).toMatchObject({
      revision: 2,
      // With no thread to name, the agent is named by its harness.
      by: 'codex',
      items: merged,
    })

    // The agent's call is answered with the plan as recorded, so it learns the ids it left out.
    expect(planAnswers.map((sent) => ({ planId: sent.planId, answer: sent.answer }))).toEqual([
      { planId: PLAN_ID, answer: { kind: 'recorded', items: merged } },
    ])

    // Written into the run the agent is working in.
    expect(planAnswers[0]?.runKey).toContain('key')
  })

  test("refuses a plan that would pass the limit once the host's steps are put back", async () => {
    const plan = planStore(undefined)

    await plan.write({ source: 'host', items: steps(40, 'host') })

    // Fifty steps of the agent's own: within the limit as a list, which its tool checks.
    const { sandbox, planAnswers } = fakeSandbox([
      [{ type: 'plan_updated', id: PLAN_ID, items: steps(50, 'own') }, done],
    ])

    const { deps: lead, signals } = recording(sandbox, { plan })

    await runVendorTurn(lead, planning())

    expect(signals).toEqual([])
    expect((await plan.read()).items).toHaveLength(40)
    expect((await plan.read()).revision).toBe(1)
    expect(planAnswers).toHaveLength(1)

    const [refused] = planAnswers.map((sent) => sent.answer)

    expect(refused?.kind).toBe('refused')
    expect(refused?.kind === 'refused' ? refused.reason : '').toContain('at most 50 items')
  })

  test('refuses a plan that breaks a rule, which only a bridge that did not check would send', async () => {
    const { sandbox, planAnswers } = fakeSandbox([
      [
        {
          type: 'plan_updated',
          id: PLAN_ID,
          items: [
            { id: 'build', title: 'Build it', status: 'pending' },
            { id: 'build', title: 'Build it again', status: 'pending' },
          ],
        },
        done,
      ],
    ])

    const { deps: lead, signals } = recording(sandbox)

    await runVendorTurn(lead, planning())

    expect(signals).toEqual([])
    expect((await lead.plan?.read())?.revision).toBe(0)

    expect(planAnswers.map((sent) => sent.answer)).toEqual([
      { kind: 'refused', reason: 'Two items have the id "build".' },
    ])
  })

  test('records a page the agent opened once for each call, and none outside the worktree', async () => {
    const { sandbox } = fakeSandbox([
      [
        { type: 'preview_opened', id: PREVIEW_ID, target: { port: 5173, path: '/settings' } },
        { type: 'preview_opened', id: PLAN_ID, target: { file: 'demo/mock.html' } },
        { type: 'preview_opened', id: QUESTION_ID, target: { file: '../other/mock.html' } },
        done,
      ],
    ])

    const { deps: lead, signals } = recording(sandbox)

    await runVendorTurn(lead, onThread('thr_lead'))

    expect(signals).toEqual([
      {
        type: 'shuttle.preview.opened',
        idempotencyKey: `shuttle-preview:${PREVIEW_ID}`,
        payload: { port: 5173, path: '/settings', by: 'thr_lead' },
      },
      {
        type: 'shuttle.preview.opened',
        idempotencyKey: `shuttle-preview:${PLAN_ID}`,
        payload: { file: 'demo/mock.html', by: 'thr_lead' },
      },
    ])
  })
})
