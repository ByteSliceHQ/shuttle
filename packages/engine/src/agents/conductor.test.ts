import { describe, expect, test } from 'bun:test'

import { typeIds } from '@swirls/looms/core'

import { DEFAULT_TEAM } from '../team'
import { fakeEnv } from '../testing/fake-env'
import { createConductorAgent, delegateTools } from './conductor'
import { createWorkerAgent } from './worker'

const conductor = createConductorAgent(fakeEnv(), 'run_1')

async function toolNames(input: { text: string; repos?: string[] }): Promise<string[]> {
  const resolved =
    (await conductor.resolveTools?.({
      runId: 'run_1',
      threadId: 'thr_c',
      turn: 1,
      input,
      ids: typeIds,
      attributes: {},
      secrets: {},
    })) ?? []

  return [...(conductor.tools ?? []), ...resolved].map((tool) => tool.name)
}

describe('conductor tools', () => {
  test('offers PR tools when repositories are linked', async () => {
    expect(await toolNames({ text: 'Fix login', repos: ['acme/glue'] })).toEqual([
      'ask_user',
      'share_file',
      'inspect_browser',
      'delegate',
      'stack_layer',
      'propose_pull_request',
    ])
  })

  test('hides PR tools when no repositories are linked', async () => {
    expect(await toolNames({ text: 'Build a todo app', repos: [] })).toEqual([
      'ask_user',
      'share_file',
      'inspect_browser',
      'delegate',
    ])
  })
})

describe('preview instructions', () => {
  const worker = createWorkerAgent(fakeEnv(), 'run_1')

  test('the conductor and the worker know how a preview is reached', () => {
    for (const agent of [conductor, worker]) {
      expect(agent.instructions).toContain('A server on 127.0.0.1 cannot be previewed')
      expect(agent.instructions).toContain('Open preview on port N')
      expect(agent.instructions).toContain('never a hard-coded ws://')
    }
  })
})

describe('delegate tools', () => {
  const worker = createWorkerAgent(fakeEnv(), 'run_1')

  function tools(team: Partial<typeof DEFAULT_TEAM>) {
    return delegateTools({ ...DEFAULT_TEAM, ...team }, { worker })
  }

  test('one tool per team member', () => {
    expect(tools({}).map((tool) => tool.name)).toEqual(['delegate'])

    expect(
      tools({ codex: true, claudeCode: true, cursor: true, antigravity: true }).map(
        (tool) => tool.name,
      ),
    ).toEqual([
      'delegate',
      'delegate_codex',
      'delegate_claude',
      'delegate_cursor',
      'delegate_antigravity',
    ])

    expect(tools({ workers: false, codex: true }).map((tool) => tool.name)).toEqual([
      'delegate_codex',
    ])
  })

  test('each tool spawns its own agent', () => {
    expect(
      tools({ codex: true, claudeCode: true, cursor: true, antigravity: true }).map(
        (tool) => `${tool.childKind}:${tool.childName}`,
      ),
    ).toEqual([
      'agent:worker',
      'agent:codex',
      'agent:claude-code',
      'agent:cursor',
      'agent:antigravity',
    ])
  })

  test('a preset cannot expose a read-only vendor role as a writable tool', () => {
    const [, codex, claude] = tools({
      codex: true,
      claudeCode: true,
      preset: 'codex-builds-claude-reviews',
    })

    expect(codex?.description).toContain('Codex builds')
    expect(claude).toBeUndefined()
    expect(codex?.description).toContain('Claude Code reviews are unavailable')
    expect(tools({ codex: true })[1]?.description).not.toContain('Role this session')
  })

  test('review and plan modes frame the task; build passes it through', () => {
    const [delegate] = tools({})

    expect(delegate?.mapInput?.({ text: 'Add a README' })).toEqual({ text: 'Add a README' })

    const review = delegate?.mapInput?.({ text: 'Check it', mode: 'review' })

    expect(JSON.stringify(review)).toContain('Do not modify any files')
  })
})
