import { Option, Schema } from 'effect'

import { agentCatalog } from '@swirls/looms/agent'
import { approvalCatalog } from '@swirls/looms/approval'
import { createModuleScope, defineEventCatalog, type JsonValue } from '@swirls/looms/core'
import { evaluatorCatalog } from '@swirls/looms/evaluator'

import { RepoRefSchema } from './repo-ref'

const LessonSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  scope: Schema.optional(Schema.String),
})

const InterjectionKindSchema = Schema.Union([
  Schema.Literal('question'),
  Schema.Literal('idea'),
  Schema.Literal('constraint'),
  Schema.Literal('correction'),
  Schema.Literal('task'),
  Schema.Literal('stop'),
])

/** Why a lead was started: for the first time, or after the one before it ended. */
const SpawnReasonSchema = Schema.Union([
  Schema.Literal('initial'),
  Schema.Literal('failed'),
  Schema.Literal('cancelled'),
  Schema.Literal('completed'),
])

/**
 * What an agent the session started is to it: its `lead`, the `reviewer` that leads a session on a
 * pull request, the `aside` that answers a question beside the work, or a `helper` or `member` the
 * lead handed work to.
 */
const SpawnedRoleSchema = Schema.Union([
  Schema.Literal('lead'),
  Schema.Literal('reviewer'),
  Schema.Literal('aside'),
  Schema.Literal('helper'),
  Schema.Literal('member'),
])

/** Whether an agent started in this role leads its session: the reviewer of a pull request does. */
export function leadsSession(role: Schema.Schema.Type<typeof SpawnedRoleSchema>): boolean {
  return role === 'lead' || role === 'reviewer'
}

/** The person a message came from. */
export const MessageAuthorSchema = Schema.Struct({ id: Schema.String, name: Schema.String })

export type MessageAuthor = Schema.Schema.Type<typeof MessageAuthorSchema>

/** A file attached to a message. The bytes are in the session's media store under `id`. */
export const AttachmentRefSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mediaType: Schema.String,
  size: Schema.Finite,
})

export type AttachmentRef = Schema.Schema.Type<typeof AttachmentRefSchema>

/**
 * Something a message points the agents at, picked after `@` in the message box. A file is named
 * by its path in the session's worktree (`<repository>/<path>`); agents open it themselves. A
 * session carries what the Worker read of it when the message was sent, since agents cannot open
 * another session.
 */
export const MessageReferenceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('file'), path: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal('session'),
    sessionId: Schema.String,
    title: Schema.String,
    /** The text the message writes it as after `@`, when that is not its title. */
    label: Schema.optional(Schema.String),
    /** What the session is about and where it got to. Absent until the Worker has read it. */
    digest: Schema.optional(Schema.String),
  }),
])

export type MessageReference = Schema.Schema.Type<typeof MessageReferenceSchema>

/** How a published change is reviewed: a pull request on GitHub, or only its branch elsewhere. */
export const ChangeReviewSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('pull_request'),
    number: Schema.Finite,
    url: Schema.String,
    draft: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal('branch') }),
])

/** How far one item of a session's plan has got. */
export const PlanItemStatusSchema = Schema.Union([
  Schema.Literal('pending'),
  Schema.Literal('in_progress'),
  Schema.Literal('completed'),
  Schema.Literal('cancelled'),
])

export type PlanItemStatus = Schema.Schema.Type<typeof PlanItemStatusSchema>

/**
 * One step of a session's plan: what the host that started it laid out, and what its agents say
 * they are doing. `id` names the step from one update to the next.
 */
export const PlanItemSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: PlanItemStatusSchema,
  /** A line or two on where the step stands. */
  detail: Schema.optional(Schema.String),
})

export type PlanItem = Schema.Schema.Type<typeof PlanItemSchema>

/** Who wrote a plan: the host that runs the session, or one of its agents. */
export const PlanSourceSchema = Schema.Union([Schema.Literal('host'), Schema.Literal('agent')])

export type PlanSource = Schema.Schema.Type<typeof PlanSourceSchema>

/**
 * Something a session can show a person as a page: a server listening on a port in its sandbox,
 * at `path` when not the root, or an HTML file in its worktree, named `<repository>/<path>`.
 */
export const PreviewTargetSchema = Schema.Union([
  Schema.Struct({ port: Schema.Finite, path: Schema.optional(Schema.String) }),
  Schema.Struct({ file: Schema.String }),
])

export type PreviewTarget = Schema.Schema.Type<typeof PreviewTargetSchema>

/** Setup commands and environment variable names: names and commands only, never values. */
export const SessionEnvironmentSchema = Schema.Struct({
  scope: Schema.NullOr(Schema.String),
  setup: Schema.Array(Schema.Struct({ repo: Schema.String, command: Schema.String })),
  env: Schema.Array(Schema.String),
})

export type SessionEnvironment = Schema.Schema.Type<typeof SessionEnvironmentSchema>

/** The pull request a review session reviews. */
export const SessionPullSchema = Schema.Struct({
  /** The `RepoRef` id of the pull request's repository. */
  repo: Schema.optional(Schema.String),
  fullName: Schema.String,
  number: Schema.Finite,
  headSha: Schema.String,
  baseSha: Schema.String,
})

export type SessionPull = Schema.Schema.Type<typeof SessionPullSchema>

/**
 * What a session is started with: its run's input. Looms checks a launch against it, and the
 * session's thread and its feed read it typed.
 */
export const SessionInputSchema = Schema.Struct({
  goal: Schema.String,
  attachments: Schema.optional(Schema.Array(AttachmentRefSchema)),
  repoUrl: Schema.optional(Schema.NullOr(Schema.String)),
  folderId: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceRunId: Schema.optional(Schema.NullOr(Schema.String)),
  /** The person who started the session. */
  ownerId: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * The name of the team of agents the session runs on, one the host offers. Absent: the host's
   * default team, or its review team for a session on a pull request.
   */
  team: Schema.optional(Schema.NullOr(Schema.String)),
  sandboxName: Schema.optional(Schema.NullOr(Schema.String)),
  repos: Schema.optional(Schema.Array(RepoRefSchema)),
  /** Per repository id, the commit the session starts from. */
  baseShas: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** Setup commands and environment variable names. Absent: none. */
  environment: Schema.optional(SessionEnvironmentSchema),
  /** How the branches the session publishes are named. Absent: Shuttle's own naming. */
  changeBranches: Schema.optional(Schema.Struct({ prefix: Schema.String })),
  playbookRunId: Schema.optional(Schema.NullOr(Schema.String)),
  playbookVersion: Schema.optional(Schema.Finite),
  lessons: Schema.optional(Schema.Array(LessonSchema)),
  pull: Schema.optional(SessionPullSchema),
  /**
   * The plan the host lays out for the session before it starts. Its agents move each step along
   * and may add steps of their own, but cannot remove or rename one of these. Absent: no plan
   * until an agent writes one.
   */
  plan: Schema.optional(Schema.Array(PlanItemSchema)),
  /** What the host that started the session attached to it. Carried, never read. */
  hostMetadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})

export type SessionInput = Schema.Schema.Type<typeof SessionInputSchema>

/** A session's start input, or undefined for a value that is not one. */
export const decodeSessionInput = (value: JsonValue): SessionInput | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(SessionInputSchema)(value))

/**
 * What a session's thread tags each of its waits with, so the wake-up says which wait it ends:
 * its mailbox, the lead's answer to a message, a helper's or an aside's end, or its lead's.
 */
export const SessionWaitTagSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('shuttle-mailbox') }),
  Schema.Struct({ kind: Schema.Literal('shuttle-lead-reply'), messageId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('shuttle-aside'), childThreadId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('shuttle-worker'), childThreadId: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal('shuttle-lead'),
    childThreadId: Schema.String,
    generation: Schema.Finite,
  }),
])

export type SessionWaitTag = Schema.Schema.Type<typeof SessionWaitTagSchema>

/** A session wait's tag, or undefined for a wait the session did not tag. */
export const decodeSessionWaitTag = (value: JsonValue | undefined): SessionWaitTag | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(SessionWaitTagSchema)(value))

export const shuttleCatalog = defineEventCatalog('shuttle', {
  'user.said': Schema.Struct({
    messageId: Schema.String,
    text: Schema.String,
    forceKind: Schema.optional(InterjectionKindSchema),
    targetThreadId: Schema.optional(Schema.String),
    /** Who sent the message. Set by the Worker from the sign-in, never by the browser. */
    author: Schema.optional(MessageAuthorSchema),
    /** Files sent with the message. The Worker has checked that each is stored for this session. */
    attachments: Schema.optional(Schema.Array(AttachmentRefSchema)),
    /** Files and sessions picked after `@`. The Worker has checked each session may be opened. */
    references: Schema.optional(Schema.Array(MessageReferenceSchema)),
  }),
  /** A message taken off the queue with what it is, on its way to the agent it is for. */
  'message.dequeued': Schema.Struct({
    messageId: Schema.String,
    kind: InterjectionKindSchema,
    targetThreadId: Schema.NullOr(Schema.String),
    text: Schema.String,
  }),
  routed: Schema.Struct({
    messageId: Schema.String,
    kind: InterjectionKindSchema,
    targetThreadId: Schema.NullOr(Schema.String),
    summary: Schema.String,
    /** True when the route held this message for the lead's next spawn. */
    queued: Schema.optional(Schema.Boolean),
    /** True when the message was handed to the live lead, which owes it a reply. */
    lead: Schema.optional(Schema.Boolean),
    /**
     * The agent the message waits for, to be read at its next step. Set only where the message
     * can still be withdrawn from that agent: not for a question, an interruption or a stop.
     */
    steeredThreadId: Schema.optional(Schema.String),
  }),
  /** A person takes back a message the agents have not read yet, to drop or edit it. */
  'user.withdrew': Schema.Struct({
    messageId: Schema.String,
  }),
  /**
   * What became of a message a person took back: `withdrawn` while the session still held it,
   * `forwarded` to the agent it waits for (whose `agent.steer.withdrawn` or
   * `agent.steer.withdraw_refused` says the rest), or `refused` once it was read or for an id
   * the session never had.
   */
  'message.withdraw.handled': Schema.Struct({
    messageId: Schema.String,
    outcome: Schema.Union([
      Schema.Literal('withdrawn'),
      Schema.Literal('forwarded'),
      Schema.Literal('refused'),
    ]),
    threadId: Schema.optional(Schema.String),
  }),
  'playbook.loaded': Schema.Struct({
    version: Schema.Finite,
    lessons: Schema.Array(LessonSchema),
  }),
  /**
   * The session started an agent: which one, as its team declares it, and what it is to the
   * session. A lead carries the generation it is and why it was started; whoever answers a
   * question beside the work carries the message it answers; a helper or member carries the tool
   * call that asked for it and the thread that asked.
   */
  'agent.spawned': Schema.Struct({
    childThreadId: Schema.String,
    /** The name the agent is declared under. */
    agent: Schema.String,
    role: SpawnedRoleSchema,
    generation: Schema.optional(Schema.Finite),
    reason: Schema.optional(SpawnReasonSchema),
    messageId: Schema.optional(Schema.String),
    toolCallId: Schema.optional(Schema.String),
    /** The thread of the agent that asked for this one. */
    recruiter: Schema.optional(Schema.String),
    /**
     * What the tool call that asked for a helper or member is answered with: that it started, and
     * how its report arrives. The call's wait takes this as its result.
     */
    output: Schema.optional(
      Schema.Struct({
        status: Schema.Literal('started'),
        /** The thread the helper works in. */
        thread: Schema.String,
        /** How its report reaches the agent that asked. */
        report: Schema.String,
      }),
    ),
  }),
  /**
   * An agent asked for a helper of its own, or handed a task to a member of its team. Sent to the
   * session's own thread by the tool that asks, so the session starts the agent and the asking
   * agent's turn goes on without waiting for it.
   */
  'helper.requested': Schema.Struct({
    toolCallId: Schema.String,
    /** The thread of the agent that asked. */
    recruiter: Schema.String,
    /** The name the agent to start is declared under. */
    agent: Schema.String,
    /** The task in the words of the agent that asked, which head the report on it. */
    task: Schema.String,
    /** What the agent is started with. */
    input: Schema.Json,
  }),
  /**
   * The session did not start what an agent asked for. `error` says why, in words the agent can
   * act on, and is what its tool call is answered with.
   */
  'helper.refused': Schema.Struct({
    toolCallId: Schema.String,
    recruiter: Schema.String,
    agent: Schema.String,
    error: Schema.String,
  }),
  /**
   * A person stopped an agent's turn from outside the conversation: the stop button, or a host's
   * own call. It is sent to the session beside Looms' own `agent.turn.stopped`, which only that
   * agent's thread sees, so the session can stop what it started for that agent too. With no
   * thread it is the whole session that was stopped, which stops its lead.
   */
  'turn.stop.requested': Schema.Struct({ threadId: Schema.optional(Schema.String) }),
  /**
   * A helper or member ended and the session passed its report to the agent that asked for it, as
   * the message `messageId` on `recruiter`'s thread. `stopped` is one a person stopped on its own.
   */
  'helper.reported': Schema.Struct({
    childThreadId: Schema.String,
    /** The thread the report went to: the agent that asked, or the lead now in its place. */
    recruiter: Schema.String,
    agent: Schema.String,
    toolCallId: Schema.String,
    status: Schema.Union([
      Schema.Literal('completed'),
      Schema.Literal('failed'),
      Schema.Literal('stopped'),
    ]),
    messageId: Schema.String,
  }),
  /**
   * An agent ended an exchange: it answered, or could not. Recorded right after Looms' own
   * `agent.reply` on the same thread, with the thread in the payload, which is what lets the
   * session wait on one agent's reply: a wait matches a payload, and `agent.reply` names no thread.
   */
  'agent.replied': Schema.Struct({
    threadId: Schema.String,
    turn: Schema.Finite,
    status: Schema.Union([
      Schema.Literal('answered'),
      Schema.Literal('stopped'),
      Schema.Literal('failed'),
    ]),
    /** The latest message the reply covers, when it answers one a caller named. */
    replyTo: Schema.optional(Schema.String),
  }),
  'reflection.launched': Schema.Struct({
    runId: Schema.String,
  }),
  'sandbox.bound': Schema.Struct({
    sandboxName: Schema.String,
    repoCount: Schema.Finite,
  }),
  /**
   * A repository's setup command ran in the session's sandbox, or was skipped. `note` is the
   * command's last output line (with any environment value hidden), or why it was skipped.
   */
  'setup.ran': Schema.Struct({
    /** The `RepoRef` id of the repository. */
    repo: Schema.String,
    status: Schema.Union([
      Schema.Literal('ok'),
      Schema.Literal('failed'),
      Schema.Literal('skipped'),
    ]),
    exitCode: Schema.NullOr(Schema.Finite),
    note: Schema.NullOr(Schema.String),
  }),
  /**
   * The skills the host gave the session, as they stand in its sandbox: said once the sandbox
   * has them, and again whenever they are asked for anew and have changed.
   */
  'skills.placed': Schema.Struct({
    sandboxName: Schema.String,
    skills: Schema.Array(
      Schema.Struct({
        /** `<bundle>:<skill>`. */
        name: Schema.String,
        description: Schema.String,
        bundle: Schema.String,
      }),
    ),
    /** What the host offered that could not be placed, and why: one line each. */
    skipped: Schema.Array(Schema.String),
  }),
  /**
   * Someone asked, from the session's PR button, for a pull request of the session's work. The
   * session opens the same publish gate an agent's proposal does.
   */
  'pr.requested': Schema.Struct({
    requestId: Schema.String,
    /** Empty to have Shuttle write one from the commits. */
    title: Schema.String,
    body: Schema.String,
    draft: Schema.Boolean,
    repo: Schema.optional(Schema.String),
    /** Who pressed the button. Set by the Worker from the sign-in. */
    requestedBy: Schema.optional(Schema.String),
  }),
  'pr.proposed': Schema.Struct({
    approvalId: Schema.String,
    title: Schema.String,
    body: Schema.String,
    draft: Schema.Boolean,
    repos: Schema.Array(Schema.String),
    /** Repo name for the layer being published; empty means all linked repos (legacy). */
    repo: Schema.optional(Schema.String),
    /** Independent stack within the repo; absent means stack 1 (legacy). */
    stackId: Schema.optional(Schema.Finite),
    layer: Schema.optional(Schema.Finite),
    parentPull: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          fullName: Schema.String,
          number: Schema.Finite,
        }),
      ),
    ),
    /** PR numbers that will be force-updated because a lower layer changed. */
    restacks: Schema.optional(Schema.Array(Schema.Finite)),
    /** When the host's approval policy stops accepting a decision. Absent or null: never. */
    expiresAt: Schema.optional(Schema.NullOr(Schema.Finite)),
    /**
     * The thread that proposed it, on a proposal addressed to the session's own thread. Absent on
     * one that reaches the session from the proposing thread, which is then the event's thread.
     */
    proposedBy: Schema.optional(Schema.String),
  }),
  'pr.published': Schema.Struct({
    approvalId: Schema.String,
    /** Agent thread that proposed the PRs. */
    threadId: Schema.optional(Schema.NullOr(Schema.String)),
    /** The pull requests opened or updated. Empty for a repository whose changes are branches. */
    pulls: Schema.Array(
      Schema.Struct({
        fullName: Schema.String,
        number: Schema.Finite,
        url: Schema.String,
        draft: Schema.Boolean,
        outcome: Schema.optional(
          Schema.Union([
            Schema.Literal('opened'),
            Schema.Literal('updated'),
            Schema.Literal('unchanged'),
          ]),
        ),
        layer: Schema.optional(Schema.Finite),
        /**
         * Who GitHub says opened it, by login: the person who approved it, or the App. Only on a
         * pull request this publish opened. Absent in earlier releases.
         */
        openedBy: Schema.optional(Schema.String),
      }),
    ),
    /** The `RepoRef` id of the repository published. */
    repo: Schema.optional(Schema.String),
    /** How the repository is named to people: `owner/name` on GitHub, else its label. */
    repoLabel: Schema.optional(Schema.String),
    /** Independent stack within the repo; absent means stack 1 (legacy). */
    stackId: Schema.optional(Schema.Finite),
    layers: Schema.optional(
      Schema.Array(
        Schema.Struct({
          layer: Schema.Finite,
          branch: Schema.String,
          parentBranch: Schema.String,
          /** How the layer is reviewed: its pull request, or its branch. Absent in earlier releases. */
          review: Schema.optional(Schema.NullOr(ChangeReviewSchema)),
          /** The layer's pull request, as earlier releases recorded it. */
          pull: Schema.optional(
            Schema.NullOr(
              Schema.Struct({
                number: Schema.Finite,
                url: Schema.String,
                draft: Schema.Boolean,
              }),
            ),
          ),
          /** What publishing did to this layer. Absent in earlier releases. */
          outcome: Schema.optional(
            Schema.Union([
              Schema.Literal('opened'),
              Schema.Literal('updated'),
              Schema.Literal('unchanged'),
            ]),
          ),
          remoteSha: Schema.String,
          publishedTree: Schema.String,
          /** The commit the layer was made on. Absent in earlier releases. */
          baseSha: Schema.optional(Schema.String),
        }),
      ),
    ),
    stack: Schema.optional(
      Schema.Union([
        Schema.Struct({
          number: Schema.Finite,
          url: Schema.String,
        }),
        Schema.Struct({
          error: Schema.String,
        }),
      ]),
    ),
  }),
  'pr.publish_failed': Schema.Struct({
    approvalId: Schema.String,
    error: Schema.String,
  }),
  /** The user rejected the publish gate; settles the proposing tool call. */
  'pr.discarded': Schema.Struct({
    approvalId: Schema.String,
    message: Schema.String,
  }),
  'review.comment.drafted': Schema.Struct({
    commentId: Schema.String,
    path: Schema.String,
    line: Schema.Finite,
    side: Schema.Union([Schema.Literal('LEFT'), Schema.Literal('RIGHT')]),
    severity: Schema.Union([
      Schema.Literal('info'),
      Schema.Literal('warning'),
      Schema.Literal('error'),
    ]),
    body: Schema.String,
    suggestion: Schema.optional(Schema.String),
  }),
  'review.submitted': Schema.Struct({
    fullName: Schema.String,
    number: Schema.Finite,
    verdict: Schema.Union([
      Schema.Literal('approve'),
      Schema.Literal('request_changes'),
      Schema.Literal('comment'),
    ]),
    commentCount: Schema.Finite,
    /** Comments whose line GitHub would not accept, sent in the review's body instead. */
    unanchoredCount: Schema.optional(Schema.Finite),
  }),
  /** GitHub refused the review, or it could not be sent. Nothing was posted. */
  'review.submit_failed': Schema.Struct({
    approvalId: Schema.String,
    error: Schema.String,
  }),
  // What a vendor agent (Codex, Claude Code) did during a turn inside the sandbox. Looms does
  // not run these steps; they are recorded so the session shows the agent's work. Each is sent
  // live as it happens and again, durably, when the turn ends.
  // The session's work was carried from one sandbox to another: between a person's machine and
  // the cloud, or between two people's sandboxes. Recorded so the history shows where each
  // stretch of work happened.
  'sandbox.moved': Schema.Struct({
    from: Schema.Union([Schema.Literal('local'), Schema.Literal('cloud')]),
    to: Schema.Union([Schema.Literal('local'), Schema.Literal('cloud')]),
    /** The machine's name, for whichever end is one. */
    device: Schema.optional(Schema.String),
    /** True when the work came from the last save because the machine could not be reached. */
    fromSave: Schema.Boolean,
  }),
  /** A move that was waiting for the session to stop could not be made. It stays where it was. */
  'sandbox.move_failed': Schema.Struct({ error: Schema.String }),
  /** The session stopped working, so its work is to be saved. `seq` is the event it stopped at. */
  'work.save_requested': Schema.Struct({ seq: Schema.Finite }),
  /**
   * The session's work was saved to its git store: the directories of the repositories it covers,
   * and none when there was nothing to save.
   */
  'work.saved': Schema.Struct({ seq: Schema.Finite, repos: Schema.Array(Schema.String) }),
  /** The session's work could not be saved, and is only in its sandbox. The next stop tries again. */
  'work.save_failed': Schema.Struct({ seq: Schema.Finite, error: Schema.String }),
  // The developer changed which vendor agents the lead may hand work to. Recorded so the session
  // history shows when an agent joined or left the team.
  'team.changed': Schema.Struct({
    codex: Schema.Boolean,
    claudeCode: Schema.Boolean,
    cursor: Schema.Boolean,
    antigravity: Schema.Boolean,
  }),
  'vendor.turn_started': Schema.Struct({
    turn: Schema.Finite,
    harness: Schema.String,
    label: Schema.String,
    model: Schema.optional(Schema.String),
    /** The person whose sign-in the turn runs on. */
    billedTo: Schema.optional(Schema.String),
  }),
  'vendor.message': Schema.Struct({
    turn: Schema.Finite,
    text: Schema.String,
  }),
  'vendor.tool_started': Schema.Struct({
    turn: Schema.Finite,
    toolCall: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      arguments: Schema.Record(Schema.String, Schema.String),
    }),
  }),
  'vendor.tool_finished': Schema.Struct({
    turn: Schema.Finite,
    toolCallId: Schema.String,
    result: Schema.String,
    error: Schema.optional(Schema.String),
  }),
  // Who pays for a turn's tokens, with the usage Looms records for it (`agent.turn.usage`),
  // right after it on the same thread. One for each usage, so a host's metering reads this one.
  'turn.billed': Schema.Struct({
    turn: Schema.Finite,
    payer: Schema.Union([
      Schema.Struct({ kind: Schema.Literal('person'), id: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('organization'), id: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('none') }),
    ]),
    input: Schema.Finite,
    output: Schema.Finite,
    cacheRead: Schema.optional(Schema.Finite),
    cacheWrite: Schema.optional(Schema.Finite),
    reasoning: Schema.optional(Schema.Finite),
    model: Schema.optional(Schema.String),
  }),
  'turn.thought': Schema.Struct({
    turn: Schema.Finite,
    text: Schema.String,
    durationMs: Schema.optional(Schema.Finite),
  }),
  /**
   * A vendor agent asked about the page a person has open in the Browser tab. Only ever sent live,
   * to the browsers following the session: the first one showing the page answers through the
   * sandbox API, into the agent's run. Nobody is left to answer it later, so it is never kept.
   */
  'browser.requested': Schema.Struct({
    turn: Schema.Finite,
    /** The agent run the answer goes to. */
    runKey: Schema.String,
    requestId: Schema.String,
    /** The agent's question as JSON, unchecked: whoever answers decodes it. */
    query: Schema.String,
  }),
  /**
   * A vendor agent took a person's message while it worked, at its next step, instead of the
   * message waiting for its next turn. Recorded on the session's log as the agent reads it: the
   * message shows as read, and can no longer be withdrawn.
   */
  'steer.delivered': Schema.Struct({
    /** The id the message was sent with (`agent.steered`'s `messageId`). */
    messageId: Schema.String,
  }),
  /** A turn was stopped, and a command it ran could not be, so it may still be running. */
  'command.left_running': Schema.Struct({
    command: Schema.String,
    /** Why it could not be stopped. */
    reason: Schema.String,
  }),
  /**
   * The session's plan, whole, each time it changes: the host laid it out or changed it, or an
   * agent moved a step along with `update_plan`. `revision` goes up by one with every write, so
   * a reader keeps the highest it has seen and an update read twice changes nothing.
   */
  'plan.updated': Schema.Struct({
    items: Schema.Array(PlanItemSchema),
    /** Who wrote it: the thread of the agent, or `host`. */
    by: Schema.String,
    source: PlanSourceSchema,
    revision: Schema.Finite,
    /** The tool call that wrote it, for one of Shuttle's own agents: what its call waits on. */
    toolCallId: Schema.optional(Schema.String),
  }),
  /**
   * A write to the session's plan that was not made, and why: the plan it would have left breaks
   * a rule, such as holding more steps than a plan may. The plan stands as it was.
   */
  'plan.refused': Schema.Struct({
    /** Who tried to write it: the thread of the agent. */
    by: Schema.String,
    reason: Schema.String,
    /** The tool call that tried, for one of Shuttle's own agents: what its call waits on. */
    toolCallId: Schema.optional(Schema.String),
  }),
  /**
   * An agent opened a page for the person to look at with `open_preview`, after checking that the
   * server answers or the file is there.
   */
  'preview.opened': Schema.Union([
    Schema.Struct({
      /** The port the server listens on in the sandbox. */
      port: Schema.Finite,
      /** The page to open on it, such as `/settings`. Absent: its root. */
      path: Schema.optional(Schema.String),
      /** The thread of the agent that opened it. */
      by: Schema.String,
    }),
    Schema.Struct({
      /** An HTML file in the session's worktree, as `<repository>/<path>`. */
      file: Schema.String,
      by: Schema.String,
    }),
  ]),
})

export const shuttleModule = createModuleScope({
  namespace: 'shuttle',
  protocolVersion: '1.0.0',
  description: 'Coding session mailbox and interjection router.',
  events: shuttleCatalog,
  observes: [agentCatalog, evaluatorCatalog, approvalCatalog],
})
