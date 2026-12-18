import { Schema } from 'effect'

import {
  AttachmentRefSchema,
  MessageAuthorSchema,
  MessageReferenceSchema,
  shuttleModule,
} from './scope'

const InterjectionKindSchema = Schema.Union([
  Schema.Literal('question'),
  Schema.Literal('idea'),
  Schema.Literal('constraint'),
  Schema.Literal('correction'),
  Schema.Literal('task'),
  Schema.Literal('stop'),
])

/** What begins the idempotency key a person's message is recorded under; its message id follows. */
export const SAID_KEY_PREFIX = 'shuttle-say:'

export const say = shuttleModule.signal({
  description: 'Send a user interjection into the Shuttle session mailbox.',
  input: Schema.Struct({
    messageId: Schema.String,
    text: Schema.String,
    forceKind: Schema.optional(InterjectionKindSchema),
    targetThreadId: Schema.optional(Schema.String),
    author: Schema.optional(MessageAuthorSchema),
    attachments: Schema.optional(Schema.Array(AttachmentRefSchema)),
    references: Schema.optional(Schema.Array(MessageReferenceSchema)),
  }),
  build: (input) =>
    shuttleModule.input('user.said', input, {
      idempotencyKey: `${SAID_KEY_PREFIX}${input.messageId}`,
    }),
})

/**
 * Takes back a message the agents have not read yet. The session records what became of it in
 * `shuttle.message.withdraw.handled`.
 */
export const withdraw = shuttleModule.signal({
  description: 'Take back a message the agents have not read yet.',
  input: Schema.Struct({ messageId: Schema.String }),
  build: ({ messageId }) =>
    shuttleModule.input(
      'user.withdrew',
      { messageId },
      { idempotencyKey: `shuttle-withdraw:${messageId}` },
    ),
})

/**
 * Tells the session a person stopped the turn of the agent on `threadId`, or with no thread the
 * whole session. It goes with Looms' `agent.turn.stopped` for each stopped thread, which the
 * session's own thread never sees.
 */
export const stopRequested = shuttleModule.signal({
  description: "Tell the session a person stopped an agent's turn, or the session.",
  input: Schema.Struct({ threadId: Schema.optional(Schema.String), key: Schema.String }),
  build: ({ threadId, key }) =>
    shuttleModule.input('turn.stop.requested', threadId === undefined ? {} : { threadId }, {
      idempotencyKey: `shuttle-stop:${threadId ?? 'session'}:${key}`,
    }),
})

/** Says which skills the session's sandbox holds, after they were asked for anew. */
export const reportSkills = shuttleModule.signal({
  description: "Record the skills now in the session's sandbox.",
  input: Schema.Struct({
    sandboxName: Schema.String,
    skills: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        bundle: Schema.String,
      }),
    ),
    skipped: Schema.Array(Schema.String),
  }),
  build: (input) => shuttleModule.input('skills.placed', input),
})

/** Asks the session to propose a pull request of its work, as its PR button does. */
export const requestPullRequest = shuttleModule.signal({
  description: 'Open the publish gate for a pull request of the session work.',
  input: Schema.Struct({
    requestId: Schema.String,
    title: Schema.String,
    body: Schema.String,
    draft: Schema.Boolean,
    repo: Schema.optional(Schema.String),
    requestedBy: Schema.optional(Schema.String),
  }),
  build: (input) =>
    shuttleModule.input('pr.requested', input, {
      idempotencyKey: `shuttle-pr-request:${input.requestId}`,
    }),
})
