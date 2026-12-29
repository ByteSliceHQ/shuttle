import { expect, test } from 'bun:test'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Suspense } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { LlmModel } from '@shuttle/api'

import { sessionQueries } from '../features/sessions/session-queries'
import { createShuttleHost, SessionComposer, Shuttle, useSessionComposerState } from '../index'
import { sessionReplayAnswers } from '../replay/answers'
import { createSessionReplay } from '../replay/session-replay'
import { capabilitiesQuery } from '../shuttle'
import { TooltipProvider } from '../ui'

const baseUrl = 'https://shuttle.example'

function WhyNotShuttle() {
  const { agentChoice } = useSessionComposerState()

  return agentChoice === null ? 'nothing to choose' : (agentChoice.unavailable ?? 'can run')
}

/** What the agent picker is told of Shuttle's own agent, for what the engine answered. */
async function whyNot(runId: string, llmModel: LlmModel): Promise<string> {
  const replay = createSessionReplay({
    baseUrl,
    runId,
    events: [
      {
        at: 0,
        type: 'runtime.thread.started',
        threadId: 'thr_root',
        payload: {
          threadId: 'thr_root',
          kind: 'agent',
          definitionName: 'session',
          definitionVersion: 'v1',
          input: {},
          parentThreadId: null,
        },
      },
    ],
    from: 1,
    speed: 0,
    answer: (request) => {
      if (request.path === '/capabilities') {
        return { modules: ['session'], previews: true, grants: false }
      }

      return request.path.endsWith('/llm-model') ? llmModel : sessionReplayAnswers(request)
    },
  })

  const host = createShuttleHost({ baseUrl, fetch: replay.fetch, runStore: replay.runStore })
  const queryClient = new QueryClient()

  await queryClient.query(sessionQueries(host, runId).harness)
  await queryClient.query(sessionQueries(host, runId).team)
  await queryClient.query(sessionQueries(host, runId).vendorModels)
  await queryClient.query(sessionQueries(host, runId).agents)
  await queryClient.query(sessionQueries(host, runId).llmModel)
  await queryClient.query(capabilitiesQuery(host))
  await host.whenRunSynced(runId, 'user_1')

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Shuttle.Provider
        host={host}
        router={{ Link: () => null, navigate: () => {}, location: null }}
        identity={{
          tenant: {
            user: { id: 'user_1', name: 'Ada', email: '' },
            org: { id: 'org_1', role: 'member' },
            runs: { workspace: 'w', personal: 'p', pulls: null, playbook: 'b' },
          },
          listPeople: () => Promise.resolve([]),
        }}
      >
        <TooltipProvider>
          <Suspense fallback="Reading">
            <Shuttle.Session id={runId} readOnly={false}>
              <SessionComposer.Root>
                <WhyNotShuttle />
              </SessionComposer.Root>
            </Shuttle.Session>
          </Suspense>
        </TooltipProvider>
      </Shuttle.Provider>
    </QueryClientProvider>,
  )
}

test("the agent picker is told when Shuttle's own agent has no model to run on", async () => {
  const model = 'anthropic/claude-sonnet-4.5'

  expect(
    await whyNot('o-org_1-session_keyless', {
      model,
      provider: null,
      unavailable: 'This agent needs a model key.',
    }),
  ).toBe('This agent needs a model key.')

  expect(await whyNot('o-org_1-session_keyed', { model, provider: null, unavailable: null })).toBe(
    'can run',
  )

  // An engine from before it said so.
  expect(await whyNot('o-org_1-session_older', { model, provider: null })).toBe('can run')
})
