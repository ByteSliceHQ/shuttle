import { describe, expect, test } from 'bun:test'

import { scopedRunId } from '@shuttle/api'
import type { LlmCompleteArgs } from '@swirls/looms/agent'

import { resolveLlm } from '../config'
import { takeTurnPayer } from '../llm'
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
  agent: { name: 'conductor', version: '1' },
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

  test('with no key from the host or the deployment, the run answers from the stub', async () => {
    const port: CredentialPort = { ...sponsorCredentials, modelKey: async () => null }
    const answered = await resolveLlm(fakeEnv(), port, undefined, runId).complete(args)

    expect(answered.message.content).toContain('[stub]')
  })

  test('a host with no model key leaves the deployment’s key in charge', async () => {
    const answered = await resolveLlm(fakeEnv(), sponsorCredentials, undefined, runId).complete(
      args,
    )

    expect(answered.message.content).toContain('[stub]')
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

    expect(fellBack.message.content).toContain('[stub]')
  })
})

/** Who the turn a call to `llm` made said pays for it. */
async function payerOfCall(llm: ReturnType<typeof resolveLlm>) {
  const signal = new AbortController().signal

  await llm.complete({ ...args, signal })

  return takeTurnPayer(signal)
}

describe('who pays for a turn of Shuttle’s own loop', () => {
  test('the deployment’s own key is nobody’s in particular', async () => {
    expect(await payerOfCall(resolveLlm(fakeEnv(), sponsorCredentials, undefined, runId))).toEqual({
      kind: 'none',
    })
  })

  test('a model key the host names is the organization’s, and none from it is nobody’s', async () => {
    const named: CredentialPort = { ...sponsorCredentials, modelKey: async () => '' }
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
