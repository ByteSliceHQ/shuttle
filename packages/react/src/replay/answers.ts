import { z } from 'zod'

import type {
  ConnectionsState,
  LlmModel,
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

const connections: ConnectionsState = {
  machine: false,
  defaultHarness: 'shuttle',
  defaultTeam: team.team,
  mode: 'memory',
  canStore: false,
  connections: [],
}

const ModelChoice = z.object({ model: z.string().min(1) })

const answers: ReadonlyArray<readonly [RegExp, object]> = [
  [/^\/capabilities$/, capabilities],
  [/^\/sessions\/[^/]+\/harness$/, harness],
  [/^\/sessions\/[^/]+\/team$/, team],
  [/^\/sessions\/[^/]+\/vendor-models$/, vendorModels],
  [/^\/sessions\/[^/]+\/llm-model$/, llmModel],
  [/^\/sessions\/[^/]+\/access$/, access],
  [/^\/sessions\/[^/]+\/sandbox\/place$/, place],
  [/^\/workspace\/connections$/, connections],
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
