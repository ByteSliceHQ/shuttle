import {
  PullPublishCard,
  questionKind,
  useConversation,
  useSteadySession,
  type ConversationRowProps,
} from '../../public'
import { AskCard } from './ask-card'
import { ReviewCard } from './review-card'

/** Something an agent asks of the reader: an answer, or leave to publish or to review. */
export function Question(props: ConversationRowProps<'question'>) {
  switch (questionKind(props.item)) {
    case 'ask':
      return <AskCard {...props} />
    case 'publish':
      return <PublishCard {...props} />
    case 'review':
      return <ReviewCard {...props} />
  }
}

/** A proposal to publish reads the whole feed, to know whether it is the session's latest. */
function PublishCard({ item, className }: ConversationRowProps<'question'>) {
  const { runId, readOnly, inspect } = useConversation()
  const { feed, identities } = useSteadySession()

  return (
    <PullPublishCard
      item={item}
      context={{ runId, readOnly, identities, onInspect: inspect, feed }}
      className={className}
    />
  )
}
