import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import type { LlmCompleteArgs } from '@swirls/looms/agent'

import { resolveLlm } from '../config'
import { takeTurnPayer } from '../llm'
import { modelSource } from '../model-source'
import { fakeEnv } from '../testing/fake-env'
import {
  payerOf,
  sponsorCredentials,
  type CredentialPort,
  type ModelKeyRequest,
} from './credentials'

const runId = scopedRunId('org1', 'session_a')

const args: LlmCompleteArgs = {
  model: 'any',
  agent: { name: 'lead', version: '1' },
  turn: 1,
  input: 'hello',
  instructions: '',
  tools: [],
  messages: [{ role: 'user', content: 'hello' }],
  run: { runId, threadId: 'thr_1', attributes: {}, secrets: {} },
}

describe('the model key for Shuttle’s own loop', () => {
  test('is asked of the host for the run and its organization, on each call', async () => {
    const asked: ModelKeyRequest[] = []

    const port: CredentialPort = {
      ...sponsorCredentials,
      modelKey: async (request) => {
        asked.push(request)
        return null
      },
    }

    const llm = resolveLlm(fakeEnv(), port, undefined, runId)

    await llm.complete(args)
    await llm.complete(args)

    expect(asked).toEqual([
      { runId, orgId: 'org1' },
      { runId, orgId: 'org1' },
    ])
  })

  test('with no key from the host, the turn says the organization needs one, and runs nothing', async () => {
    for (const none of [null, '']) {
      const port: CredentialPort = { ...sponsorCredentials, modelKey: async () => none }
      const answered = await resolveLlm(fakeEnv(), port, undefined, runId).complete(args)

      expect(answered.message.content).toContain('This agent needs a model key')
      expect(answered.message.content).toContain('Add an OpenRouter key for your organization')
      expect(answered.message.content).not.toContain('hello')
      expect(answered.usage).toEqual({ input: 0, output: 0 })
    }
  })

  test('with no key in the deployment, the turn says which one to set', async () => {
    const answered = await resolveLlm(fakeEnv(), sponsorCredentials, undefined, runId).complete(
      args,
    )

    expect(answered.message.content).toContain('Set OPENROUTER_API_KEY')
  })

  test('the placeholder answers only where it was asked for', async () => {
    const asked = fakeEnv({ SHUTTLE_LLM: 'stub' })
    const answered = await resolveLlm(asked, sponsorCredentials, undefined, runId).complete(args)

    expect(answered.message.content).toBe('[stub] Acknowledged: hello')
  })

  test('a key added since is taken up on the next call', async () => {
    let key: string | null = null
    const port: CredentialPort = { ...sponsorCredentials, modelKey: async () => key }

    expect(await modelSource(fakeEnv(), port, null, runId)).toEqual({ kind: 'none' })

    key = 'sk-or-org'

    expect(await modelSource(fakeEnv(), port, null, runId)).toEqual({
      kind: 'key',
      key: 'sk-or-org',
      payer: 'organization',
    })
  })

  test("the deployment's key stands in for a host that names none, not for an empty one", async () => {
    const env = fakeEnv({ OPENROUTER_API_KEY: 'sk-or-deployment', SHUTTLE_LLM: 'stub' })

    const sourceWith = (named: string | null) =>
      modelSource(env, { ...sponsorCredentials, modelKey: async () => named }, null, runId)

    expect(await sourceWith(null)).toEqual({
      kind: 'key',
      key: 'sk-or-deployment',
      payer: 'deployment',
    })

    expect(await sourceWith('')).toEqual({ kind: 'stub' })
  })

  test('a host-supplied llm port overrides OpenRouter when it returns an adapter, and falls back on null', async () => {
    const customCalls: Array<{ runId: string; orgId: string | null }> = []

    const answered = await resolveLlm(fakeEnv(), sponsorCredentials, undefined, runId, {
      resolve: async (req) => {
        customCalls.push(req)

        return {
          complete: async () => ({
            message: { role: 'assistant', content: 'from swirls inference' },
          }),
        }
      },
    }).complete(args)

    expect(customCalls).toEqual([{ runId, orgId: 'org1' }])
    expect(answered.message.content).toBe('from swirls inference')

    const fellBack = await resolveLlm(fakeEnv(), sponsorCredentials, undefined, runId, {
      resolve: async () => null,
    }).complete(args)

    expect(fellBack.message.content).toContain('This agent needs a model key')
  })
})

/**
 * Who the turn a call to `llm` made said pays for it. The turn is stopped before it starts, so a
 * call with a key reaches no provider.
 */
async function payerOfCall(llm: ReturnType<typeof resolveLlm>) {
  const signal = AbortSignal.abort()

  await llm.complete({ ...args, signal }).catch(() => {})

  return takeTurnPayer(signal)
}

describe('who pays for a turn of Shuttle’s own loop', () => {
  test('the deployment’s own key is nobody’s in particular', async () => {
    const env = fakeEnv({ OPENROUTER_API_KEY: 'sk-or-deployment' })

    expect(await payerOfCall(resolveLlm(env, sponsorCredentials, undefined, runId))).toEqual({
      kind: 'none',
    })
  })

  test('a model key the host names is the organization’s, and none from it is nobody’s', async () => {
    const named: CredentialPort = { ...sponsorCredentials, modelKey: async () => 'sk-or-org' }
    const unnamed: CredentialPort = { ...sponsorCredentials, modelKey: async () => null }

    expect(await payerOfCall(resolveLlm(fakeEnv(), named, undefined, runId))).toEqual({
      kind: 'organization',
      id: 'org1',
    })

    expect(await payerOfCall(resolveLlm(fakeEnv(), unnamed, undefined, runId))).toEqual({
      kind: 'none',
    })
  })

  test('the host’s model port answers for the organization', async () => {
    const llm = resolveLlm(fakeEnv(), sponsorCredentials, undefined, runId, {
      resolve: () => ({ complete: async () => ({ message: { role: 'assistant', content: '' } }) }),
    })

    expect(await payerOfCall(llm)).toEqual({ kind: 'organization', id: 'org1' })
  })
})

describe('payerOf', () => {
  test('names the person or organization a vendor turn runs on, and nobody without one', () => {
    expect(payerOf({ kind: 'person', userId: 'user_1' })).toEqual({ kind: 'person', id: 'user_1' })

    expect(payerOf({ kind: 'organization', orgId: 'org1' })).toEqual({
      kind: 'organization',
      id: 'org1',
    })

    expect(payerOf(null)).toEqual({ kind: 'none' })
  })
})
