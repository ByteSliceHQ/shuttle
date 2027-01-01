import { describe, expect, test } from 'bun:test'

import {
  browserSessionKey,
  PREVIEW_BROWSER_CLI_PATH,
  PREVIEW_BROWSER_REQUEST_ENV,
} from '@shuttle/sandbox/bridge/browser/protocol'
import { isJsonObject, parseJson, stringField } from '@shuttle/sandbox/bridge/json'
import type { ExecOptions } from '@shuttle/sandbox/workspace'
import type { ToolContext } from '@swirls/looms/agent'
import { typeIds } from '@swirls/looms/core'

import type { EngineEnv, SessionSandboxStub } from '../env'
import { resolveHost } from '../ports/host'
import { defineShuttleAgent } from '../team/agent'
import { defineTeam, traitsOfTeams } from '../team/team'
import { createToolbox } from '../team/toolbox'
import { fakeEnv } from '../testing/fake-env'
import { memoryStorage } from '../testing/memory-storage'
import { runVendorTurn, type VendorTurnDeps } from '../vendor/turn'
import { createBrowsePreviewTool } from './browse-preview'

function fakeContext(threadId = 'thr_1'): ToolContext {
  return {
    runId: 'o-acme-qa_1',
    threadId,
    turn: 1,
    toolCallId: 'tc_1',
    effectId: 'eff_1',
    ids: typeIds,
    attributes: {},
    secrets: {},
    progress: async () => {},
    signal: new AbortController().signal,
  }
}

function fakeSandboxEnv(options: {
  readonly mode?: 'container' | 'memory'
  readonly onExec?: (
    command: string,
    execOptions?: ExecOptions,
  ) => { stdout: string; stderr: string; exitCode: number }
  readonly previewBrowser?: EngineEnv['PREVIEW_BROWSER']
}): EngineEnv {
  const stub: Partial<SessionSandboxStub> = {
    getMode: async () => ({ mode: options.mode ?? 'container' }),
    ensureRepos: async () => ({ root: '/workspace/repos' }),
    ensureWorktree: async () => ({ root: '/workspace/sessions/o-acme-qa_1', repoDirs: [] }),
    hasWorktrees: async () => ({ here: true }),
    exec: async (command, execOptions) =>
      options.onExec?.(command, execOptions) ?? { stdout: '', stderr: '', exitCode: 0 },
    kill: async () => ({ stopped: true }),
  }

  return fakeEnv({
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: test stub only exercises SANDBOX.getByName.
    SANDBOX: { getByName: () => stub } as unknown as EngineEnv['SANDBOX'],
    PREVIEW_BROWSER: options.previewBrowser,
  })
}

describe('createBrowsePreviewTool', () => {
  test('refuses non-loopback URLs before touching the sandbox', async () => {
    let touched = false

    const env = fakeSandboxEnv({
      onExec: () => {
        touched = true

        return { stdout: '', stderr: '', exitCode: 0 }
      },
    })

    const tool = createBrowsePreviewTool(env, 'o-acme-qa_1')
    const out = await tool.handler({ action: 'open', url: 'https://example.com' }, fakeContext())

    expect(touched).toBe(false)
    expect(out).toMatchObject({ ok: false, action: 'open' })
  })

  test('refuses in-memory sandboxes', async () => {
    const env = fakeSandboxEnv({ mode: 'memory' })
    const tool = createBrowsePreviewTool(env, 'o-acme-qa_1')

    const out = await tool.handler({ action: 'open', url: 'http://127.0.0.1:4173/' }, fakeContext())

    expect(out).toMatchObject({ ok: false, action: 'open' })
    expect(isJsonObject(out) ? stringField(out, 'error') : '').toContain('memory')
  })

  test('invokes browser/cli.ts via SHUTTLE_BROWSER_REQUEST env and applies host port policy', async () => {
    const seen: { command: string; env?: Readonly<Record<string, string>> }[] = []

    const env = fakeSandboxEnv({
      previewBrowser: { allowedPorts: [4173] },
      onExec: (command, execOptions) => {
        seen.push({ command, env: execOptions?.env })

        return {
          stdout: JSON.stringify({
            ok: true,
            action: 'open',
            url: 'http://127.0.0.1:4173/',
            title: 'Kayaks',
            snapshot: '- button "Reserve" [ref=e1]',
          }),
          stderr: '',
          exitCode: 0,
        }
      },
    })

    const tool = createBrowsePreviewTool(env, 'o-acme-qa_1')

    const blocked = await tool.handler(
      { action: 'open', url: 'http://127.0.0.1:3000/' },
      fakeContext(),
    )

    expect(blocked).toMatchObject({ ok: false })

    expect(isJsonObject(blocked) ? stringField(blocked, 'error') : '').toContain(
      'Blocked port 3000',
    )

    expect(seen).toHaveLength(0)

    const opened = await tool.handler(
      { action: 'open', url: 'http://127.0.0.1:4173/', viewport: { width: 390, height: 844 } },
      fakeContext(),
    )

    expect(opened).toMatchObject({
      ok: true,
      action: 'open',
      url: 'http://127.0.0.1:4173/',
      title: 'Kayaks',
    })

    expect(isJsonObject(opened) ? stringField(opened, 'summary') : '').toContain(
      '<preview_data kind="snapshot">',
    )

    expect(seen).toHaveLength(1)
    expect(seen[0]?.command).toContain(PREVIEW_BROWSER_CLI_PATH)
    expect(seen[0]?.command).not.toContain('4173')

    expect(JSON.parse(seen[0]?.env?.[PREVIEW_BROWSER_REQUEST_ENV] ?? '{}')).toMatchObject({
      session: browserSessionKey('o-acme-qa_1', 'thr_1'),
      screenshotDir: '/workspace/.shuttle/o-acme-qa_1/browser',
      policy: { allowedPorts: [4173] },
      input: {
        action: 'open',
        url: 'http://127.0.0.1:4173/',
        viewport: { width: 390, height: 844 },
      },
    })
  })
})

describe('agents working at the same time', () => {
  test('each keep a browser of their own from call to call', async () => {
    const sessions: string[] = []

    const env = fakeSandboxEnv({
      onExec: (_command, execOptions) => {
        const request = parseJson(execOptions?.env?.[PREVIEW_BROWSER_REQUEST_ENV] ?? '')

        sessions.push(isJsonObject(request) ? (stringField(request, 'session') ?? '') : '')

        return { stdout: JSON.stringify({ ok: true, action: 'read' }), stderr: '', exitCode: 0 }
      },
    })

    // A tool is made once for the session and called by whichever agent holds it.
    const tool = createBrowsePreviewTool(env, 'o-acme-qa_1')

    for (const thread of ['thr_lead', 'thr_helper', 'thr_lead']) {
      await tool.handler({ action: 'read' }, fakeContext(thread))
    }

    expect(sessions[0]).toBe(sessions[2] ?? '')
    expect(sessions[0]).not.toBe(sessions[1])
    expect(sessions).not.toContain('')
  })
})

describe('ShuttleToolbox, ShuttleHost, and vendor turns for browse_preview', () => {
  test('marks previewBrowser as read-only so readOnly QA agents keep it', async () => {
    const env = fakeSandboxEnv({})
    const toolbox = createToolbox({ env, runId: 'o-acme-qa_1' })

    expect(toolbox.previewBrowser.access).toBe('read')
    expect(toolbox.previewBrowser.tool.name).toBe('browse_preview')

    const qaAgent = defineShuttleAgent({
      name: 'qa',
      readOnly: true,
      instructions: ({ shuttle }) => ['Test the preview.', shuttle.previewBrowser],
      tools: ({ shuttle }) => [shuttle.previewBrowser, shuttle.files],
    })

    const def = qaAgent.define({ env, runId: 'o-acme-qa_1' })

    const resolved = await def.resolveTools?.({
      input: { text: 'Test booking' },
      runId: 'o-acme-qa_1',
      threadId: 'thr_1',
      turn: 1,
      ids: typeIds,
      attributes: {},
      secrets: {},
    })

    expect(resolved?.map((tool) => tool.name)).toEqual([
      'browse_preview',
      'read_file',
      'grep',
      'git_diff',
    ])
  })

  test('propagates previewBrowser through resolveHost and team traits', () => {
    const resolved = resolveHost({
      env: fakeSandboxEnv({}),
      previewBrowser: { allowedPorts: [4173] },
    })

    expect(resolved.env.PREVIEW_BROWSER).toEqual({ allowedPorts: [4173] })

    const vendorQa = defineShuttleAgent({
      name: 'vendor-qa',
      harness: 'claude-code',
      previewBrowser: { allowedPorts: [4173] },
      instructions: ({ shuttle }) => ['Test the app.', shuttle.previewBrowser],
    })

    const team = defineTeam({ name: 'qa', lead: vendorQa })
    const traits = traitsOfTeams([team])('vendor-qa')

    expect(traits?.previewBrowser).toEqual({ allowedPorts: [4173] })
  })

  test('passes shuttleTools.browsePreview and previewBrowser config on vendor turns when enabled', async () => {
    const started: Parameters<VendorTurnDeps['sandbox']['startAgentRun']>[0][] = []
    const storage = memoryStorage()

    const sandbox: VendorTurnDeps['sandbox'] = {
      startAgentRun: async (input) => {
        started.push(input)

        return { started: true }
      },
      readAgentEvents: async () => ({
        events: [
          { seq: 1, at: Date.now(), type: 'turn_done', status: 'completed', text: 'All good.' },
        ],
        offset: 1,
        done: true,
      }),
      agentRunState: async () => ({ state: 'exited' }),
      stopAgentRun: async () => ({ ok: true }),
      collectAgentFiles: async () => ({ files: {} }),
      removeAgentHome: async () => ({ ok: true }),
      sweepAgentHomes: async () => ({ ok: true }),
      sendAgentSteer: async () => ({ written: true }),
      sendAskAnswer: async () => ({ delivered: true }),
      sendPlanAnswer: async () => ({ delivered: true }),
    }

    await runVendorTurn(
      {
        harness: 'claude-code',
        runId: 'o-acme-qa_1',
        cwd: '/workspace/sessions/o-acme-qa_1',
        sandbox,
        storage,
        browser: false,
        previewBrowser: { allowedPorts: [4173] },
        credentials: {
          get: async () => ({ env: { ANTHROPIC_API_KEY: 'sk-test' } }),
          put: async () => {},
          keepsSignIn: false,
        },
        sleep: async () => {},
      },
      {
        agent: { name: 'vendor-qa', version: '1' },
        turn: 1,
        input: { text: 'Verify the booking form.' },
        instructions: 'Test the app.',
        messages: [{ role: 'user', content: 'Verify the booking form.' }],
        tools: [],
        run: { runId: 'o-acme-qa_1', threadId: 'thr_1', attributes: {}, secrets: {} },
      },
    )

    const turn = started[0]

    expect(turn?.mode).toBe('turn')

    if (turn?.mode === 'turn') {
      expect(turn.request.shuttleTools).toMatchObject({
        browser: false,
        browsePreview: true,
      })

      expect(turn.request.previewBrowser).toEqual({
        session: browserSessionKey('o-acme-qa_1', 'thr_1'),
        screenshotDir: '/workspace/.shuttle/o-acme-qa_1/browser',
        policy: { allowedPorts: [4173] },
      })

      expect(turn.request.instructions).toContain('browse_preview')
    }
  })
})
