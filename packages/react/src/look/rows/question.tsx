import {
  AgentAvatar,
  PullPublishCard,
  questionKind,
  useConversation,
  useSteadySession,
  type ConversationRowProps,
} from '../../public'
import { cn } from '../../ui'
import { AskCard } from './ask-card'
import { ReviewCard } from './review-card'

type QuestionCardProps = Pick<ConversationRowProps<'question'>, 'item' | 'className'>

/** Something an agent asks of the reader, beside who asks it. */
export function Question({ item, className }: ConversationRowProps<'question'>) {
  const { identity } = useConversation()

  return (
    <div className={cn('flex gap-3', className)}>
      <AgentAvatar identity={identity(item.threadId)} threadId={item.threadId} />
      <QuestionCard item={item} />
    </div>
  )
}

/** The question by itself: an answer it wants, or leave to publish or to review. */
export function QuestionCard(props: QuestionCardProps) {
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
function PublishCard({ item, className }: QuestionCardProps) {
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
