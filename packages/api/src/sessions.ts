import { oc } from '@orpc/contract'
import { z } from 'zod'

import { Ok, SessionParams } from './common'
import {
  HarnessId,
  SessionHarness,
  SessionTeam,
  SessionVendorModels,
  Team,
  VendorModelChoice,
} from './harness'

/** Agent permissions. A person may still edit between turns. */
export const AgentMode = z.enum(['build', 'plan', 'review'])
export const AgentPolicy = z.object({
  mode: AgentMode,
  /** Additional cap per native worker task. Null keeps the engine's own limit. */
  workerTurns: z.number().int().min(1).max(60).nullable(),
})
export type AgentPolicy = z.infer<typeof AgentPolicy>

export const SessionVisibility = z.enum(['private', 'public'])
export type SessionVisibility = z.infer<typeof SessionVisibility>

/**
 * Who can open a session. A private one opens for its owner and members only; a public one for
 * everyone in the organization. `canShare` says whether the caller may change any of this.
 */
export const SessionAccess = z.object({
  ownerId: z.string().nullable(),
  memberIds: z.array(z.string()).readonly(),
  visibility: SessionVisibility,
  canShare: z.boolean(),
})
export type SessionAccess = z.infer<typeof SessionAccess>

/** Who opens a pull request: the person who approves it, or Shuttle (the host's GitHub App). */
export const PullRequestOpener = z.enum(['you', 'shuttle'])
export type PullRequestOpener = z.infer<typeof PullRequestOpener>

/** Who someone can open a session's pull requests as. */
export const PullRequestOpeners = z.object({
  /** Their GitHub account, when the host can open a pull request as them. */
  you: z.object({ login: z.string() }).nullable(),
  /** Whether the host can act as a person at all, so connecting GitHub would let them. */
  connectable: z.boolean(),
})
export type PullRequestOpeners = z.infer<typeof PullRequestOpeners>

/** What an agent is on its team. */
export const TeamAgentRole = z.enum(['lead', 'member', 'helper', 'aside', 'reviewer'])
export type TeamAgentRole = z.infer<typeof TeamAgentRole>

/** One agent of a team, as the host declared it. */
export const TeamAgent = z.object({
  /** What its threads run as, and how a message is addressed to it. */
  name: z.string(),
  /** What people see it called. */
  label: z.string(),
  description: z.string(),
  /**
   * `lead` takes the session's messages, or `reviewer` on a team that reviews a pull request. A
   * `member` is handed work by the lead, a `helper` is recruited by it for one task, and the
   * `aside` answers a question beside the work.
   */
  role: TeamAgentRole,
  /** What runs its turns: `shuttle` for Shuttle's own loop, else the vendor agent. */
  harness: z.string(),
  /**
   * Whether a message sent while the agent works reaches it at its next step. When false the
   * message waits until the agent's run ends and starts its next turn; the message box says so
   * and offers to interrupt the run and send it at once.
   */
  midRunSteer: z.boolean(),
})
export type TeamAgent = z.infer<typeof TeamAgent>

/**
 * A team of agents a session runs on, as the host declared it. Every message goes to its lead as
 * the person wrote it.
 */
export const AgentTeam = z.object({
  name: z.string(),
  label: z.string(),
  /** Whether a message marked as a question is answered beside the work by an agent of its own. */
  aside: z.boolean(),
  agents: z.array(TeamAgent).readonly(),
})
export type AgentTeam = z.infer<typeof AgentTeam>

/** The teams a new session can be started on, and the one it is on when it names none. */
export const OfferedTeams = z.object({
  teams: z.array(AgentTeam).readonly(),
  defaultTeam: z.string(),
})
export type OfferedTeams = z.infer<typeof OfferedTeams>

export const INTERJECTION_KINDS = [
  'question',
  'idea',
  'constraint',
  'correction',
  'task',
  'stop',
] as const

export const InterjectionKind = z.enum(INTERJECTION_KINDS)
export type InterjectionKind = z.infer<typeof InterjectionKind>

export const MAX_ATTACHMENTS = 10

export const AssetId = z.string().regex(/^ast_[0-9a-f]{32}$/)

/** Most things one message may point at with `@`. */
export const MAX_REFERENCES = 20

/**
 * A path in the session's worktree, `<repository>/<path>`: relative, with no `.` or `..` parts,
 * so it cannot name anything outside the worktree.
 */
export const WorktreePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !path.startsWith('/') &&
      !path.includes('\0') &&
      path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    { message: 'must be a path inside the session worktree' },
  )

/** Something picked after `@` in the message box, as the browser names it. */
export const MessageReferenceInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), path: WorktreePath }),
  z.object({
    kind: z.literal('session'),
    sessionId: z.string().min(1).max(256),
    /**
     * The text the session is written as after `@`, when it is not just its title: two sessions
     * with the same title are told apart by a number.
     */
    label: z.string().min(1).max(300).optional(),
  }),
])
export type MessageReferenceInput = z.infer<typeof MessageReferenceInput>

/** A skill the host gave a session, as it stands in the session's sandbox. */
export const SessionSkill = z.object({
  /** `<bundle>:<skill>`. */
  name: z.string(),
  description: z.string(),
  bundle: z.string(),
  /** Its folder in the sandbox. */
  path: z.string(),
})
export type SessionSkill = z.infer<typeof SessionSkill>

export const SessionSkills = z.object({
  /** The sandbox the skills are in. Null for a session that has not bound one yet. */
  sandboxName: z.string().nullable(),
  skills: z.array(SessionSkill),
  /** What the host offered that could not be placed, and why: one line each. */
  skipped: z.array(z.string()),
})
export type SessionSkills = z.infer<typeof SessionSkills>

export const SessionSkillsRefresh = SessionSkills.extend({
  /** True when the sandbox's skills are not what they were before. */
  changed: z.boolean(),
  /** Why the skills could not be asked for or written, when they could not. */
  failed: z.string().nullable(),
})
export type SessionSkillsRefresh = z.infer<typeof SessionSkillsRefresh>

/** One model offered by a host-supplied inference provider. */
export const HostLlmModel = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  shortLabel: z.string().min(1).optional(),
  description: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
})
export type HostLlmModel = z.infer<typeof HostLlmModel>

/**
 * Metadata describing a host-supplied inference provider for a session (for example, a host's
 * managed inference gateway). When present on `LlmModel`, the Build UI renders this provider and
 * its models in place of Shuttle's built-in OpenRouter list.
 */
export const HostLlmProvider = z.object({
  providerId: z.string().min(1),
  providerLabel: z.string().min(1),
  /** Optional display label replacing "Shuttle" in the harness switcher. */
  harnessLabel: z.string().min(1).optional(),
  defaultModel: z.string().min(1),
  models: z.array(HostLlmModel).min(1),
  /** When false, vendor harness switching (Claude Code, Codex, etc.) is hidden for this session. */
  allowOtherHarnesses: z.boolean().optional(),
})
export type HostLlmProvider = z.infer<typeof HostLlmProvider>

export const LlmModel = z.object({
  model: z.string(),
  /** Present when the host plugs in its own inference provider for this session. */
  provider: HostLlmProvider.nullable().optional(),
  /**
   * Why Shuttle's own loop cannot run in this session, for the person to read: it has no model
   * key. Null when it can run, and left out by a backend from before it was said.
   */
  unavailable: z.string().nullable().optional(),
})
export type LlmModel = z.infer<typeof LlmModel>

const IndexedRun = z.record(z.string(), z.unknown())

export const PlaybookLesson = z.object({
  id: z.string(),
  text: z.string(),
  scope: z.string(),
  evidence: z.array(z.object({ runId: z.string(), seq: z.number() })),
  sourceRunId: z.string(),
})
export type PlaybookLesson = z.infer<typeof PlaybookLesson>

export const PlaybookState = z.object({
  version: z.number(),
  lessons: z.array(PlaybookLesson),
  proposed: z.record(z.string(), PlaybookLesson.omit({ id: true })).optional(),
})
export type PlaybookState = z.infer<typeof PlaybookState>

export const sessionsContract = {
  list: oc
    .route({ method: 'GET', path: '/sessions' })
    .output(z.object({ sessions: z.array(IndexedRun), note: z.string().optional() })),

  tree: oc
    .route({ method: 'GET', path: '/sessions/{id}/tree' })
    .input(SessionParams)
    .output(
      z.object({ sessionId: z.string(), runs: z.array(IndexedRun), note: z.string().optional() }),
    ),

  access: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/access' })
      .input(SessionParams)
      .output(SessionAccess),

    /** Changes who a session is shared with, its visibility, or both. Owner only. */
    update: oc
      .route({ method: 'PUT', path: '/sessions/{id}/access' })
      .input(
        SessionParams.extend({
          memberIds: z.array(z.string().min(1).max(128)).optional(),
          visibility: SessionVisibility.optional(),
        }),
      )
      .output(SessionAccess),
  },

  /** Sends a person's message into a session. The author is taken from the sign-in. */
  say: oc
    .route({ method: 'POST', path: '/sessions/{id}/say' })
    .input(
      SessionParams.extend({
        /** Chosen by the sender, so the message can be shown before the session confirms it. */
        messageId: z.string().trim().min(1).max(128),
        text: z.string().default(''),
        forceKind: InterjectionKind.optional(),
        targetThreadId: z.string().optional(),
        /** Ids of files already uploaded to this session. */
        attachments: z.array(AssetId).max(MAX_ATTACHMENTS).default([]),
        /** Files and sessions picked after `@`. */
        references: z.array(MessageReferenceInput).max(MAX_REFERENCES).default([]),
      }),
    )
    .output(z.object({ messageId: z.string() })),

  /**
   * Takes back a message the agents have not read yet, to drop it or send it again changed. The
   * session's `shuttle.message.withdraw.handled` says what became of it.
   */
  withdraw: oc
    .route({ method: 'POST', path: '/sessions/{id}/withdraw' })
    .input(SessionParams.extend({ messageId: z.string().trim().min(1).max(128) }))
    .output(z.object({ messageId: z.string() })),

  /** Asks the session for a pull request of its work. Answers with the publish card's id. */
  pullRequest: oc
    .route({ method: 'POST', path: '/sessions/{id}/pull-request' })
    .input(
      SessionParams.extend({
        title: z.string().optional(),
        body: z.string().optional(),
        draft: z.boolean().optional(),
        repo: z.string().optional(),
      }),
    )
    .output(z.object({ approvalId: z.string() })),

  /**
   * Who the person asking can open this session's pull requests as. `you` is their GitHub
   * account, when the host can act as them there; without it Shuttle opens them. `connectable`
   * says whether connecting a GitHub account would change that.
   */
  pullRequestOpener: oc
    .route({ method: 'GET', path: '/sessions/{id}/pull-request/opener' })
    .input(SessionParams)
    .output(PullRequestOpeners),

  rename: oc
    .route({ method: 'POST', path: '/sessions/{id}/rename' })
    .input(SessionParams.extend({ title: z.string().trim().min(1).max(120) }))
    .output(z.object({ runId: z.string(), title: z.string() })),

  archive: oc
    .route({ method: 'POST', path: '/sessions/{id}/archive' })
    .input(SessionParams)
    .output(z.object({ runId: z.string(), archived: z.literal(true) })),

  restore: oc
    .route({ method: 'POST', path: '/sessions/{id}/restore' })
    .input(SessionParams)
    .output(z.object({ runId: z.string(), archived: z.literal(false) })),

  /** Stops the turn an agent thread is in. */
  stop: oc
    .route({ method: 'POST', path: '/sessions/{id}/stop' })
    .input(SessionParams.extend({ threadId: z.string().trim().min(1) }))
    .output(Ok.extend({ threadId: z.string() })),

  /** Stops one agent thread in a session, and every thread beneath it. */
  stopThread: oc
    .route({ method: 'POST', path: '/sessions/{id}/threads/{threadId}/stop' })
    .input(SessionParams.extend({ threadId: z.string().min(1) }))
    .output(Ok.extend({ threadId: z.string() })),

  /** The skills the host gave this session. */
  skills: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/skills' })
      .input(SessionParams)
      .output(SessionSkills),
    /** Asks the host for them anew. Agents have what it answers from their next turn. */
    refresh: oc
      .route({ method: 'POST', path: '/sessions/{id}/skills/refresh' })
      .input(SessionParams)
      .output(SessionSkillsRefresh),
  },

  llmModel: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/llm-model' })
      .input(SessionParams)
      .output(LlmModel),
    set: oc
      .route({ method: 'PUT', path: '/sessions/{id}/llm-model' })
      .input(SessionParams.extend({ model: z.string().trim().min(1) }))
      .output(LlmModel),
  },

  harness: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/harness' })
      .input(SessionParams)
      .output(SessionHarness),
    set: oc
      .route({ method: 'PUT', path: '/sessions/{id}/harness' })
      .input(SessionParams.extend({ harness: HarnessId }))
      .output(SessionHarness),
  },

  policy: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/agent-policy' })
      .input(SessionParams)
      .output(AgentPolicy),
    set: oc
      .route({ method: 'PUT', path: '/sessions/{id}/agent-policy' })
      .input(SessionParams.extend({ policy: AgentPolicy }))
      .output(AgentPolicy),
  },

  /**
   * The team of agents this session runs on: who leads it, who the lead can hand work to, and
   * how a message reaches them. A session keeps the team it started on.
   */
  agents: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/agents' })
      .input(SessionParams)
      .output(AgentTeam),
  },

  team: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/team' })
      .input(SessionParams)
      .output(SessionTeam),
    set: oc
      .route({ method: 'PUT', path: '/sessions/{id}/team' })
      .input(SessionParams.extend({ team: Team }))
      .output(SessionTeam),
  },

  /** The model and effort each vendor agent runs on in this session. */
  vendorModels: {
    get: oc
      .route({ method: 'GET', path: '/sessions/{id}/vendor-models' })
      .input(SessionParams)
      .output(SessionVendorModels),
    set: oc
      .route({ method: 'PUT', path: '/sessions/{id}/vendor-models' })
      .input(SessionParams.extend({ harness: HarnessId }).extend(VendorModelChoice.shape))
      .output(SessionVendorModels),
  },
}

export const teamsContract = {
  /** The teams of agents a new session can be started on, and the host's default. */
  list: oc.route({ method: 'GET', path: '/workspace/teams' }).output(OfferedTeams),
}

export const playbookContract = {
  get: oc
    .route({ method: 'GET', path: '/playbook' })
    .output(z.object({ runId: z.string(), playbook: PlaybookState, note: z.string().optional() })),

  /** Starts the organization's playbook run if it has not been started. */
  ensure: oc
    .route({ method: 'POST', path: '/playbook/ensure' })
    .output(z.object({ runId: z.string(), created: z.boolean(), status: z.string().optional() })),
}
