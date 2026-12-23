import { MessageSquareDashed } from 'lucide-react'

import { Conversation, type ConversationRows } from '../public'
import { EmptyState, JumpToLatest } from '../ui'
import { rows as shuttleRows } from './rows'

/**
 * The conversation as Shuttle shows it: the session's top level, or the open agent's own
 * timeline. `rows` draws some kinds of row another way and leaves the rest.
 */
export function ShuttleConversation({ rows }: { rows?: Partial<ConversationRows> }) {
  return (
    <Conversation.Root>
      <Conversation.Rows
        rows={{ ...shuttleRows, ...rows }}
        className="conversation-fade @container"
        // By the width of the pane, not the window's: the conversation can be a narrow column.
        itemClassName="px-4 @3xl:px-6"
        rowClassName="message-row mx-auto w-full max-w-3xl py-1.5"
        enteringClassName="rise-in"
        paddingStart={16}
        paddingEnd={28}
        empty={drawEmpty}
      >
        <Conversation.Latest
          render={(props, { arrived }) => <JumpToLatest {...props} arrived={arrived} />}
        />
      </Conversation.Rows>
    </Conversation.Root>
  )
}

function drawEmpty({ ownTimeline }: { readonly ownTimeline: boolean }) {
  return ownTimeline ? (
    <EmptyState icon={<MessageSquareDashed />} title="Nothing here yet">
      This agent has not said or done anything so far.
    </EmptyState>
  ) : (
    <EmptyState icon={<MessageSquareDashed />} title="Connecting to the session">
      What the session says and does shows here as soon as it starts.
    </EmptyState>
  )
}
