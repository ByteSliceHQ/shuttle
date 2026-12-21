import { describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { defineTool } from '@swirls/looms/agent'

import { fakeEnv } from '../testing/fake-env'
import { accessOf, narrowToMode, narrowToRecruiter, toolsOf, type TeamToolEntry } from './grant'
import { createToolbox } from './toolbox'

function hostTool(name: string) {
  return defineTool({
    name,
    description: `The host's ${name} tool`,
    input: z.object({}),
    handler: () => ({ ok: true }),
  })
}

function namesOf(entries: readonly TeamToolEntry[]): string[] {
  return toolsOf(entries).map((tool) => tool.name)
}

const shuttle = createToolbox({ env: fakeEnv(), runId: 'run_1' })

/** Everything Shuttle gives an agent, and two tools of a host's own. */
const everything: TeamToolEntry[] = [
  ...shuttle.files,
  shuttle.shell,
  shuttle.browser,
  shuttle.share,
  ...shuttle.pulls,
  shuttle.ask,
  ...shuttle.history,
  hostTool('deploy'),
  { tool: hostTool('lookup'), access: 'read' },
]

describe('a tool with no access', () => {
  test('counts as one that writes', () => {
    expect(accessOf(hostTool('deploy'))).toBe('write')
    expect(accessOf({ tool: hostTool('deploy') })).toBe('write')
    expect(accessOf({ tool: hostTool('lookup'), access: 'read' })).toBe('read')
  })
})

describe('the session permissions', () => {
  test('leave a building agent every tool it was declared with', () => {
    expect(namesOf(narrowToMode(everything, 'build'))).toEqual(namesOf(everything))
  })

  test('strip every tool that writes in a plan, a host tool with no access among them', () => {
    const kept = narrowToMode(everything, 'plan')

    expect(kept.every((entry) => entry.access === 'read')).toBe(true)

    expect(namesOf(kept)).toEqual([
      'read_file',
      'grep',
      'git_diff',
      'inspect_browser',
      'ask_user',
      'session_status',
      'query_events',
      'run_tree',
      'friction',
      'lookup',
    ])

    for (const stripped of [
      'write_file',
      'edit_file',
      'bash',
      'share_file',
      'stack_layer',
      'propose_pull_request',
      'deploy',
    ]) {
      expect(namesOf(kept)).not.toContain(stripped)
    }
  })

  test('strip the same tools in a review', () => {
    expect(namesOf(narrowToMode(everything, 'review'))).toEqual(
      namesOf(narrowToMode(everything, 'plan')),
    )
  })
})

describe('a helper', () => {
  const recruiter: TeamToolEntry[] = [...shuttle.files, shuttle.browser, hostTool('deploy')]

  test('never holds a tool its recruiter lacks', () => {
    const held = narrowToRecruiter(everything, recruiter)

    expect(namesOf(held)).toEqual(namesOf(recruiter))
    expect(namesOf(held)).not.toContain('bash')
    expect(namesOf(held)).not.toContain('propose_pull_request')
  })

  test('holds only what was asked for it', () => {
    expect(namesOf(narrowToRecruiter([shuttle.browser, shuttle.shell], recruiter))).toEqual([
      'inspect_browser',
    ])
  })

  test('holds a tool as its recruiter does, whatever access was asked for', () => {
    const asked: TeamToolEntry[] = [{ tool: hostTool('deploy'), access: 'read' }]
    const held = narrowToRecruiter(asked, recruiter)

    expect(held.map(accessOf)).toEqual(['write'])
    expect(narrowToMode(held, 'plan')).toEqual([])
  })

  test('holds nothing that writes once its recruiter is narrowed to a plan', () => {
    const held = narrowToRecruiter(everything, narrowToMode(recruiter, 'plan'))

    expect(namesOf(held)).toEqual(['read_file', 'grep', 'git_diff', 'inspect_browser'])
  })

  test('holds a tool once, however often it was asked for', () => {
    expect(namesOf(narrowToRecruiter([shuttle.browser, shuttle.browser], recruiter))).toEqual([
      'inspect_browser',
    ])
  })
})
