import { z } from 'zod'

import type {
  AgentTeam,
  LlmModel,
  OfferedTeams,
  SandboxPlace,
  SessionAccess,
  SessionHarness,
  SessionTeam,
  SessionVendorModels,
} from '@shuttle/api'

import type { ShuttleCapabilities } from '../shuttle/host'
import type { ReplayRequest } from './session-replay'

const capabilities: ShuttleCapabilities = { modules: ['session'], previews: false, grants: false }
const harness: SessionHarness = { harness: 'shuttle' }

const team: SessionTeam = {
  team: {
    workers: true,
    codex: false,
    claudeCode: false,
    cursor: false,
    antigravity: false,
    preset: 'none',
  },
}

/**
 * The agents Shuttle's recordings were made with, a conductor leading workers, unless the page
 * showing one says otherwise.
 */
const agents: AgentTeam = {
  name: 'conducted',
  label: 'Conductor and workers',
  aside: true,
  agents: [
    {
      name: 'conductor',
      label: 'Conductor',
      description: 'Plans, delegates, verifies',
      role: 'lead',
      harness: 'shuttle',
    },
    {
      name: 'worker',
      label: 'Worker',
      description: 'Implements in the sandbox',
      role: 'member',
      harness: 'shuttle',
    },
    {
      name: 'narrator',
      label: 'Narrator',
      description: 'Answers questions about the session',
      role: 'aside',
      harness: 'shuttle',
    },
  ],
}

const offered: OfferedTeams = { teams: [agents], defaultTeam: agents.name }

const vendorModels: z.infer<typeof SessionVendorModels> = { choices: {} }
const llmModel: LlmModel = { model: 'anthropic/claude-sonnet-4.5', provider: null }

const access: SessionAccess = {
  ownerId: null,
  memberIds: [],
  visibility: 'private',
  canShare: false,
}

const place: SandboxPlace = {
  pending: null,
  leftBehind: null,
  personal: false,
  holderId: null,
  here: true,
  sandbox: { provider: 'replay', location: 'cloud' },
  local: null,
  cloud: { provider: 'replay', movable: false },
}

const ModelChoice = z.object({ model: z.string().min(1) })

const answers: ReadonlyArray<readonly [RegExp, object]> = [
  [/^\/capabilities$/, capabilities],
  [/^\/sessions\/[^/]+\/harness$/, harness],
  [/^\/sessions\/[^/]+\/team$/, team],
  [/^\/sessions\/[^/]+\/agents$/, agents],
  [/^\/workspace\/teams$/, offered],
  [/^\/sessions\/[^/]+\/vendor-models$/, vendorModels],
  [/^\/sessions\/[^/]+\/llm-model$/, llmModel],
  [/^\/sessions\/[^/]+\/access$/, access],
  [/^\/sessions\/[^/]+\/sandbox\/place$/, place],
]

/**
 * What a session with nothing behind it answers for the things a session's parts read on
 * arrival: which agent runs it, who can open it, where its files are. Give it to
 * `createSessionReplay` as `answer`, or call it from an `answer` of the host's own for whatever
 * that does not cover.
 */
export function sessionReplayAnswers(request: ReplayRequest): object | undefined {
  // The model picked in the message box is kept by the page, so saying it back is enough.
  if (request.method === 'PUT' && /^\/sessions\/[^/]+\/llm-model$/.test(request.path)) {
    const picked = ModelChoice.safeParse(request.body)
    const saved: LlmModel = { model: picked.success ? picked.data.model : llmModel.model }

    return saved
  }

  if (request.method !== 'GET') {
    return undefined
  }

  return answers.find(([path]) => path.test(request.path))?.[1]
}
