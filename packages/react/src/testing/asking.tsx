import type { ReactNode } from 'react'

import { Conversation, useSteadySession, type ConversationItems } from '../index'
import type { ReplayEvent } from '../replay/session-replay'
import { replayedSession, sessionEvents } from './replayed-session'

type Question = ConversationItems['question']

/** Draws each question of the session with what is given. */
function Each({ children }: { children: (item: Question) => ReactNode }) {
  const { items } = useSteadySession().feed

  return items.map((item) => (item.kind === 'question' ? children(item) : null))
}

let runs = 0

/** A session whose agent asks something, and a way to draw what it asks. */
export async function asking(...events: ReplayEvent[]) {
  runs += 1

  const id = `o-org1-asking${runs}`
  const { session, ...rest } = await replayedSession(id, sessionEvents(...events))

  return {
    ...rest,
    id,
    draw: (children: (item: Question) => ReactNode, readOnly = false) =>
      session(
        <Conversation.Root>
          <Each>{children}</Each>
        </Conversation.Root>,
        { readOnly },
      ),
  }
}
