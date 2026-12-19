import { Predicate, Schema } from 'effect'

import { shuttleModule } from './scope'

const LessonSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  scope: Schema.optional(Schema.String),
})

const RoutingShape = Schema.Struct({
  chips: Schema.Array(
    Schema.Struct({
      messageId: Schema.String,
      kind: Schema.String,
      summary: Schema.String,
      targetThreadId: Schema.NullOr(Schema.String),
    }),
  ),
})

export type RoutingState = typeof RoutingShape.Type

export const routing = shuttleModule.projection({
  name: 'routing',
  shape: RoutingShape,
  initialState: { chips: [] },
  reduce(state, event): RoutingState {
    if (event.type !== 'shuttle.routed') {
      return state
    }

    return {
      chips: [
        ...state.chips,
        {
          messageId: event.payload.messageId,
          kind: event.payload.kind,
          summary: event.payload.summary,
          targetThreadId: event.payload.targetThreadId,
        },
      ],
    }
  },
})

const TranscriptShape = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      messageId: Schema.String,
      role: Schema.Union([
        Schema.Literal('user'),
        Schema.Literal('assistant'),
        Schema.Literal('system'),
      ]),
      text: Schema.String,
      threadId: Schema.optional(Schema.String),
    }),
  ),
  playbookVersion: Schema.Finite,
  lessons: Schema.Array(LessonSchema),
})

export type TranscriptState = typeof TranscriptShape.Type

export const transcript = shuttleModule.projection({
  name: 'transcript',
  shape: TranscriptShape,
  initialState: { messages: [], playbookVersion: 0, lessons: [] },
  reduce(state, event): TranscriptState {
    if (event.type === 'shuttle.user.said') {
      return {
        ...state,
        messages: [
          ...state.messages,
          {
            messageId: event.payload.messageId,
            role: 'user' as const,
            text: event.payload.text,
          },
        ],
      }
    }

    if (event.type === 'agent.message' && event.payload.message.role === 'assistant') {
      const content = event.payload.message.content
      const text = Predicate.isString(content) ? content : JSON.stringify(content)
      return {
        ...state,
        messages: [
          ...state.messages,
          {
            messageId: event.id,
            role: 'assistant' as const,
            text,
            threadId: event.threadId ?? undefined,
          },
        ],
      }
    }

    if (event.type === 'shuttle.playbook.loaded') {
      return {
        ...state,
        playbookVersion: event.payload.version,
        lessons: event.payload.lessons,
      }
    }

    return state
  },
})
