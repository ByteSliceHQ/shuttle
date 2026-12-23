import { createOpenRouter } from '@openrouter/ai-sdk-provider'

import { orgOfRun, personalRunId, scopedRunId } from '@shuttle/api'
import { environmentValues } from '@shuttle/sandbox/environment'
import { isLocalSandbox, userOfSandbox } from '@shuttle/sandbox/names'
import { sessionWorkDir } from '@shuttle/sandbox/workspace'
import {
  DEFAULT_THINKING_LIMIT,
  type AgentTurnResult,
  type LlmAdapter,
  type LlmCompleteArgs,
} from '@swirls/looms/agent'
import type { AttachmentResolver } from '@swirls/looms/ai-vercel'
import type { Projector } from '@swirls/looms/projectors'
import { d1ReplicaDatabase, sqliteReplica } from '@swirls/looms/projectors/replica/sqlite'

import { vendorHarnessOfModel } from './agents/vendor-member'
import { collectSharedFiles, shareInstructions, stageAttachments } from './assets/sandbox'
import { getAsset } from './assets/store'
import { shuttleAttributes } from './attributes'
import { sandboxStub, type EngineEnv } from './env'
import { createFirehoseProjector } from './firehose/projector'
import { isVendorHarness, readPinnedHarness, writeStoredHarness } from './harness'
import {
  createReasoningLlm,
  createStubThinkingLlm,
  getTurnThread,
  NO_PAYER,
  reasoningEffortFor,
  recordTurnPayer,
  rejectsReasoningParams,
  type TurnPayer,
} from './llm'
import { loomsStub } from './looms-stub'
import {
  billedToLabel,
  payerOf,
  resolveTurnOwner,
  turnCredentials,
  type CredentialPort,
} from './ports/credentials'
import type { HostLlmPort } from './ports/host'
import { present } from './present'
import { agentRestriction, readAgentPolicy, taskMode } from './session/agent-policy'
import { decisionSandbox, readSandboxBinding, sandboxNameForSession } from './session/bind-sandbox'
import { prepareSessionSandbox } from './session/handoff'
import { planStore } from './session/plan'
import {
  createSessionProgressProjector,
  type LogTail,
  type ProgressReport,
} from './session/progress'
import { sessionOwner, type SessionOwner } from './session/session-owner'
import { sessionSkills } from './session/skills'
import { askerOfTurn, rememberAsker } from './session/sponsor'
import { onTeam, readPinnedTeam, writeStoredTeam, type Team } from './team'
import { shuttleTraits, type AgentTraitsOf } from './team/traits'
import { runNames } from './tenancy/run-names'
import { harnessOffered, signInFilesPresent, vendorHarnessInfo } from './vendor/harnesses'
import { readVendorModelChoice } from './vendor/models'
import { createVendorRelayProjector } from './vendor/relay'
import { runVendorTurn } from './vendor/turn'
import { createWorkspaceActivityProjector } from './workspace/activity'

/** Largest image and document sent to a model itself. Larger ones are named with their path. */
const MAX_MODEL_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_MODEL_DOCUMENT_BYTES = 20 * 1024 * 1024
const MODEL_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/**
 * Reads an attached file for a model call: images and PDFs within the size models accept.
 * Anything else is left to its sandbox path, which the message text names.
 */
function modelAttachmentResolver(bucket: R2Bucket, runId: string): AttachmentResolver {
  return async (attachment) => {
    const limit = MODEL_IMAGE_TYPES.has(attachment.mediaType)
      ? MAX_MODEL_IMAGE_BYTES
      : attachment.mediaType === 'application/pdf'
        ? MAX_MODEL_DOCUMENT_BYTES
        : 0

    if (limit === 0 || (attachment.size ?? 0) > limit) {
      return null
    }

    const found = await getAsset(bucket, runId, attachment.id)

    return found && found.ref.size <= limit
      ? new Uint8Array(await found.object.arrayBuffer())
      : null
  }
}

/** Copies the files attached to `messages` into the session's sandbox. Never fails a turn. */
async function stageMessageAttachments(
  env: EngineEnv,
  storage: DurableObjectStorage,
  runId: string,
  boundSandboxName: string,
  messages: LlmCompleteArgs['messages'],
  owner: SessionOwner,
): Promise<void> {
  const attachments = messages.flatMap((message) =>
    (message.attachments ?? []).map((attachment) => ({
      id: attachment.id,
      name: attachment.name ?? attachment.id,
    })),
  )

  if (!env.ASSETS || attachments.length === 0) {
    return
  }

  try {
    const sandboxName = await sandboxNameForSession(env, storage, runId, boundSandboxName, owner)

    await stageAttachments({
      bucket: env.ASSETS,
      sandbox: sandboxStub(env, sandboxName),
      sandboxName,
      storage,
      runId,
      attachments,
    })
  } catch {
    // The turn still runs; the agent finds the path missing and says so.
  }
}

export const DEFAULT_LLM_MODEL = 'anthropic/claude-sonnet-5.5'
export const LLM_MODEL_STORAGE_KEY = 'shuttle:llmModel'

function reasoningSettingsFor(modelId: string) {
  return { effort: reasoningEffortFor(modelId) }
}

/**
 * How long a model may think before a reply. The ones asked for high effort are left to it. The
 * others include models that go round in circles, most of all when a review finds nothing wrong.
 */
function thinkingLimitFor(modelId: string): number | undefined {
  return reasoningEffortFor(modelId) === 'high' ? undefined : DEFAULT_THINKING_LIMIT
}

export function defaultLlmModel(env: EngineEnv): string {
  return present(env.LOOMS_MODEL?.trim()) ?? DEFAULT_LLM_MODEL
}

/**
 * The team for a session. One with no team of its own takes the workspace default on first use
 * and keeps it, like its harness.
 */
export async function resolveTeam(
  env: EngineEnv,
  storage: DurableObjectStorage,
  runId: string,
): Promise<Team> {
  const pinned = await readPinnedTeam(storage)

  if (pinned) {
    return pinned
  }

  const preferred = await loomsStub(env.LOOMS_RUN, workspaceRunId(env, orgOfRun(runId))).getTeam()

  // The developer may have set this session's team while the default was being fetched. Their
  // choice wins over the default.
  return (await readPinnedTeam(storage)) ?? writeStoredTeam(storage, preferred.team)
}

/**
 * The model adapter for a run. A session set to a vendor harness (Codex, Claude Code) runs each
 * turn on that agent in the sandbox container; every other session uses OpenRouter.
 */
export function resolveLlm(
  env: EngineEnv,
  credentialPort: CredentialPort,
  storage?: DurableObjectStorage,
  runId?: string,
  hostLlm?: HostLlmPort | null,
  traitsOf: AgentTraitsOf = shuttleTraits,
): LlmAdapter {
  const openRouter = resolveOpenRouterLlm(env, credentialPort, storage, runId, hostLlm)

  if (storage === undefined || runId === undefined || runId === '') {
    return openRouter
  }

  return {
    complete: async (args: LlmCompleteArgs) => {
      // Only a coding session, which has a sandbox bound to it, runs on a vendor agent. Side
      // runs such as reflection have none: they must not spend the developer's subscription or
      // start a container of their own.
      const binding = await readSandboxBinding(storage, runId)

      if (!binding) {
        return openRouter.complete(args)
      }

      // Worked out on every turn, including the ones OpenRouter runs: a lead on OpenRouter
      // may hand its work to a vendor agent, which then runs on this person's sign-in.
      // Remembered only once the turn goes ahead, below: a turn that is refused must not change
      // whom the session, its tools and its delegated agents work for.
      const asker = await askerOfTurn(storage, args.messages)
      const { sponsorId } = asker

      // A session with no harness of its own takes the workspace default on its first turn and
      // keeps it, so changing the default later does not switch a session that is under way.
      let sessionHarness = await readPinnedHarness(storage)

      if (sessionHarness === null) {
        const preferred = await loomsStub(
          env.LOOMS_RUN,
          workspaceRunId(env, orgOfRun(runId)),
        ).getHarness()

        // A harness the developer picked while the default was being fetched wins over it.
        sessionHarness =
          (await readPinnedHarness(storage)) ??
          (await writeStoredHarness(storage, preferred.harness))
      }

      // In a hybrid session the lead delegates to vendor agents on its team. Such an agent
      // names its harness as its model, whatever the session itself runs on.
      const memberHarness = vendorHarnessOfModel(args.model)
      const harness = memberHarness ?? sessionHarness

      // An agent the host does not offer never runs, whatever set it on the session or team.
      if (!harnessOffered(env, harness)) {
        return {
          message: {
            role: 'assistant',
            content: `${isVendorHarness(harness) ? vendorHarnessInfo(harness).label : harness} is not offered here. Pick another agent for this session.`,
          },
          usage: { input: 0, output: 0 },
        }
      }

      const orgId = orgOfRun(runId)
      const credentials = loomsStub(env.LOOMS_RUN, workspaceRunId(env, orgId))

      // Whose credential a vendor turn runs on is the port's to say, once per turn. A standalone
      // Shuttle says: the person it is working for, and nobody's when no one has asked.
      const owner = isVendorHarness(harness)
        ? await resolveTurnOwner(credentialPort, {
            runId,
            orgId,
            harness,
            sponsorId,
            sponsorConnected:
              sponsorId === null
                ? []
                : (await credentials.listCredentials(sponsorId)).map((entry) => entry.harness),
          })
        : null

      // Where the session works is decided by its own turns, from its own harness, and passed
      // straight on. A turn of an agent the lead delegated to runs where the session is.
      const session = await sessionOwner(
        env,
        storage,
        runId,
        memberHarness === null
          ? { sponsorId, harness, owner: isVendorHarness(harness) ? owner : undefined }
          : undefined,
        decisionSandbox(env, storage, runId, binding.sandboxName),
      )

      // The session is still working for someone else in their own sandbox, and stays there until
      // that agent is done. This turn neither runs there nor moves the work out from under it.
      if (memberHarness === null && session.personal && session.sponsorId !== sponsorId) {
        return stillWorkingElsewhere(sponsorId === null ? null : session.sponsorId)
      }

      await rememberAsker(storage, asker)

      // Every agent can open an attached file by path, so the files are in the sandbox before
      // the turn that first mentions them.
      await stageMessageAttachments(
        env,
        storage,
        runId,
        binding.sandboxName,
        args.messages,
        session,
      )

      const policy = await readAgentPolicy(storage)

      const restricted = agentRestriction(
        policy,
        args.agent.name,
        args.input,
        args.turn,
        isVendorHarness(harness),
        traitsOf,
      )

      if (restricted !== null) {
        return {
          message: { role: 'assistant', content: restricted },
          usage: { input: 0, output: 0 },
        }
      }

      if (!isVendorHarness(harness)) {
        const mode = taskMode(policy, args.input)

        if (
          mode !== 'build' &&
          (args.toolSpecs?.length ?? args.tools.length) > 0 &&
          // An agent declared to build is told to build: outside a build it gets a brief that
          // matches the tools it has left. One that only ever reads keeps its own.
          traitsOf(args.agent.name)?.readOnly === false
        ) {
          const task =
            mode === 'plan'
              ? 'Produce an implementation plan with verification steps.'
              : 'Review the current changes and report actionable findings with file paths.'

          const instructions = `You are a read-only coding assistant. ${task} Use the available inspection tools. Never claim to have changed files or executed tests.`
          // Looms includes the initial instructions in both fields. Keep compaction calls untouched.
          return openRouter.complete({
            ...args,
            instructions,
            messages: args.messages.map((message, index) =>
              index === 0 && message.role === 'system'
                ? { ...message, content: instructions }
                : message,
            ),
          })
        }

        return openRouter.complete(args)
      }

      const label = vendorHarnessInfo(harness).label

      if (
        memberHarness !== null &&
        !onTeam(await resolveTeam(env, storage, runId), memberHarness)
      ) {
        return {
          message: {
            role: 'assistant',
            content: `${label} is not on this session's team. Add it from the agent picker to delegate to it.`,
          },
          usage: { input: 0, output: 0 },
        }
      }

      const sandboxName = await sandboxNameForSession(
        env,
        storage,
        runId,
        binding.sandboxName,
        session,
      )

      const sandbox = sandboxStub(env, sandboxName)
      // Judged by the name: where every sandbox counts as personal, a folder's still belongs to
      // no one.
      const holder = userOfSandbox(sandboxName)

      // A person's own sandbox or machine runs only their turns. A turn the port gives to anyone
      // else, an organization or nobody included, does not run there.
      if (holder !== null && !(owner?.kind === 'person' && owner.userId === holder)) {
        return notInThisSandbox(label)
      }

      if ((await sandbox.getMode()).mode !== 'container') {
        return {
          message: {
            role: 'assistant',
            content: `${label} sessions need the container sandbox. Set SHUTTLE_WORKSPACE_MODE=container and restart Shuttle.`,
          },
          usage: { input: 0, output: 0 },
        }
      }

      // Sets the sandbox up, and first moves the session into it if it was working elsewhere.
      await prepareSessionSandbox(env, storage, runId, binding, session)

      const turn = turnCredentials(credentialPort, credentials, { orgId }, owner)

      // Read last, so a model picked while the sandbox was being prepared still applies. A
      // session with no choice of its own uses the most recent one made anywhere.
      const choice =
        (await readVendorModelChoice(storage, harness)) ??
        (await credentials.getVendorModelChoices()).choices[harness]

      // A metering host reads who paid from the session's log, beside the turn's usage.
      recordTurnPayer(args.signal, payerOf(turn.owner))

      return runVendorTurn(
        {
          harness,
          runId,
          cwd: sessionWorkDir(runId, binding.repos),
          sandbox,
          storage,
          choice: choice ?? undefined,
          environmentValues: () => environmentValues(env.ENVIRONMENT, runId, binding.environment),
          member:
            memberHarness === null
              ? undefined
              : { threadId: getTurnThread(args.signal) ?? crypto.randomUUID() },
          // The turn runs on the sign-in of the person it is working for, and on no one else's.
          // A session Shuttle started itself, which nobody has spoken in, has no one's.
          billedTo: turn.owner === null ? undefined : billedToLabel(turn.owner),
          signInStaysInSandbox: holder !== null,
          signInPresent: async () =>
            (await sandbox.exec(signInFilesPresent(vendorHarnessInfo(harness).credentialFiles)))
              .exitCode === 0,
          onMachine: isLocalSandbox(sandboxName),
          // An agent a team declared by its instructions is that on a vendor agent too.
          agentInstructions:
            traitsOf(args.agent.name)?.instructsVendor === true ? args.instructions : undefined,
          shareInstructions: shareInstructions(runId),
          skills: await sessionSkills(storage, runId, sandboxName),
          collectShared: () =>
            collectSharedFiles({
              bucket: env.ASSETS,
              sandbox,
              runId,
              sharedBy: getTurnThread(args.signal) ?? harness,
            }),
          credentials: turn,
          // The gate that asks the person the agent's questions goes on the session's own log.
          signalRun: async (events) => {
            await loomsStub(env.LOOMS_RUN, runId).signal(events, { wake: 'schedule' })
          },
          plan: planStore(storage),
        },
        args,
      )
    },
  }
}

/**
 * A turn for someone else while the session works for one person in their own sandbox. `holder` is
 * named to a person who asked, who is in the session's organization as the holder is.
 */
function stillWorkingElsewhere(holder: string | null): AgentTurnResult {
  return {
    message: {
      role: 'assistant',
      content: `This session is still working for ${holder ?? 'someone else'} in their own sandbox, and that clears by itself when their agent finishes: send your message again then.`,
    },
    usage: { input: 0, output: 0 },
  }
}

/** A turn that the sandbox the session works in may not run. */
function notInThisSandbox(label: string): AgentTurnResult {
  return {
    message: {
      role: 'assistant',
      content: `${label} is not connected for this session's sandbox: it belongs to one person and runs only their own sign-ins. Pick another agent for this task, or start a session of your own.`,
    },
    usage: { input: 0, output: 0 },
  }
}

/**
 * The OpenRouter adapter for a run. When the host's credentials port names a model key for the
 * run's organization, its model calls are made with that key, asked for on each call so a key
 * the organization changes is taken up; otherwise with the deployment's `OPENROUTER_API_KEY`.
 * With neither, the run answers from a stub.
 */
function resolveOpenRouterLlm(
  env: EngineEnv,
  credentialPort: CredentialPort,
  storage?: DurableObjectStorage,
  runId?: string,
  hostLlm?: HostLlmPort | null,
): LlmAdapter {
  if (
    (hostLlm === undefined || hostLlm === null) &&
    (credentialPort.modelKey === undefined || runId === undefined || runId === '')
  ) {
    const deployment = openRouterLlm(env, env.OPENROUTER_API_KEY, storage, runId)

    // The deployment's own key is nobody's in particular.
    return {
      complete: (args) => {
        recordTurnPayer(args.signal, NO_PAYER)

        return deployment.complete(args)
      },
    }
  }

  // One adapter per key, so a run keeps the models it learned reject reasoning settings.
  const adapters = new Map<string, LlmAdapter>()
  const orgId = runId === undefined || runId === '' ? null : orgOfRun(runId)
  const organization: TurnPayer = orgId === null ? NO_PAYER : { kind: 'organization', id: orgId }

  return {
    complete: async (args: LlmCompleteArgs) => {
      if (hostLlm !== undefined && hostLlm !== null && runId !== undefined && runId !== '') {
        const custom = await hostLlm.resolve({ orgId, runId })

        if (custom !== null) {
          const stored = storage ? await storage.get<string>(LLM_MODEL_STORAGE_KEY) : undefined
          const selected = present(stored?.trim())

          // The host's model port answers for the organization the run belongs to.
          recordTurnPayer(args.signal, organization)

          return custom.complete(selected === undefined ? args : { ...args, model: selected })
        }
      }

      const modelKey =
        runId !== undefined && runId !== ''
          ? await credentialPort.modelKey?.({ orgId, runId })
          : null

      const hasModelKey = modelKey !== undefined && modelKey !== null

      // A key the host named for the organization is the organization's; the deployment's own
      // is nobody's in particular.
      recordTurnPayer(args.signal, hasModelKey ? organization : NO_PAYER)

      const key = modelKey ?? env.OPENROUTER_API_KEY ?? ''

      const adapter = adapters.get(key) ?? openRouterLlm(env, key, storage, runId)

      adapters.set(key, adapter)

      return adapter.complete(args)
    },
  }
}

function openRouterLlm(
  env: EngineEnv,
  apiKey: string | undefined,
  storage?: DurableObjectStorage,
  runId?: string,
): LlmAdapter {
  if (apiKey === undefined || apiKey === '') {
    return createStubThinkingLlm()
  }

  const openrouter = createOpenRouter({ apiKey })
  const fallback = defaultLlmModel(env)
  /** Models that rejected OpenRouter reasoning params stay on the plain chat path. */
  const plainChatModels = new Set<string>()

  const resolveAttachment =
    env.ASSETS !== undefined && runId !== undefined && runId !== ''
      ? modelAttachmentResolver(env.ASSETS, runId)
      : undefined

  return {
    complete: async (args: LlmCompleteArgs) => {
      const stored = storage ? await storage.get<string>(LLM_MODEL_STORAGE_KEY) : undefined
      const modelId = present(stored?.trim()) ?? fallback

      const withReasoning = !plainChatModels.has(modelId)

      const model = withReasoning
        ? openrouter.chat(modelId, {
            reasoning: reasoningSettingsFor(modelId),
            usage: { include: true },
          })
        : openrouter.chat(modelId, {
            usage: { include: true },
          })

      const llm = createReasoningLlm({
        model,
        stream: true,
        resolveAttachment,
        thinkingLimit: thinkingLimitFor(modelId),
        modelWithoutThinking: withReasoning
          ? openrouter.chat(modelId, {
              reasoning: { enabled: false, effort: 'none' },
              usage: { include: true },
            })
          : undefined,
      })

      try {
        return await llm.complete(args)
      } catch (cause) {
        if (!withReasoning || !rejectsReasoningParams(cause)) {
          throw cause
        }

        plainChatModels.add(modelId)

        return createReasoningLlm({
          model: openrouter.chat(modelId, { usage: { include: true } }),
          stream: true,
          resolveAttachment,
          thinkingLimit: thinkingLimitFor(modelId),
        }).complete(args)
      }
    },
  }
}

export async function readStoredLlmModel(
  storage: DurableObjectStorage,
  env: EngineEnv,
): Promise<string> {
  const stored = await storage.get<string>(LLM_MODEL_STORAGE_KEY)
  return present(stored?.trim()) ?? defaultLlmModel(env)
}

export async function writeStoredLlmModel(
  storage: DurableObjectStorage,
  model: string,
): Promise<string> {
  const trimmed = model.trim()

  if (trimmed === '') {
    throw new Error('model is required')
  }

  await storage.put(LLM_MODEL_STORAGE_KEY, trimmed)
  return trimmed
}

export interface ProjectorContext {
  readonly runId: string
  readonly storage?: DurableObjectStorage
  /** Where the host takes the run's progress, when it takes it. */
  readonly progress?: ProgressReport
  /** Where the run's log ends, so the host is only told where the run stands now. */
  readonly tail?: LogTail
}

export function resolveProjectors(env: EngineEnv, context?: ProjectorContext): Projector[] {
  const projectors: Projector[] = []

  if (env.REPLICA) {
    projectors.push(
      sqliteReplica({
        database: d1ReplicaDatabase(env.REPLICA),
        migrate: 'auto',
        additionalFields: shuttleAttributes,
      }),
    )
  }

  if (context) {
    projectors.push(createFirehoseProjector(env, context.runId, context.storage))
    projectors.push(createWorkspaceActivityProjector(env, context.runId, context.storage))

    projectors.push(
      createSessionProgressProjector(
        env,
        context.runId,
        context.storage,
        context.progress,
        context.tail,
      ),
    )

    // Hands a vendor agent the messages and answers meant for it while it works.
    if (context.storage) {
      projectors.push(createVendorRelayProjector(context.runId, context.storage))
    }
  }

  return projectors
}

/**
 * Each organization has one playbook, one workspace and one pulls run. `orgId` is null only for
 * a run that belongs to no organization (see `run-id.ts` in `@shuttle/api`).
 */
export function playbookRunId(env: EngineEnv, orgId: string | null): string {
  return scopedRunId(orgId, runNames(env).playbook)
}

export function workspaceRunId(env: EngineEnv, orgId: string | null): string {
  return scopedRunId(orgId, runNames(env).workspace)
}

/**
 * A person's own workspace run. It lists the sessions that are private to them or shared with
 * them; the organization's workspace run lists the public ones.
 */
export function personalWorkspaceRunId(env: EngineEnv, orgId: string, userId: string): string {
  return personalRunId(orgId, userId, runNames(env).workspace)
}

export function pullsRunId(env: EngineEnv, orgId: string | null): string {
  return scopedRunId(orgId, runNames(env).pulls)
}
