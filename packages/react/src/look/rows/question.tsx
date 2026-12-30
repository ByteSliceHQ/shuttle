import { AgentAvatar, questionKind, useConversation, type ConversationRowProps } from '../../public'
import { cn } from '../../ui'
import { AskCard } from './ask-card'
import { PublishCard } from './publish-card'
import { ReviewCard } from './review-card'

/** Something an agent asks of the reader, beside who asks it. */
export function Question({ item, className }: ConversationRowProps<'question'>) {
  const { identity } = useConversation()

  return (
    <div className={cn('flex gap-3', className)}>
      <AgentAvatar identity={identity(item.threadId, item)} threadId={item.threadId} />
      <QuestionCard item={item} />
    </div>
  )
}

/** The question by itself: an answer it wants, or leave to publish or to review. */
export function QuestionCard(props: Pick<ConversationRowProps<'question'>, 'item' | 'className'>) {
  switch (questionKind(props.item)) {
    case 'ask':
      return <AskCard {...props} />
    case 'publish':
      return <PublishCard {...props} />
    case 'review':
      return <ReviewCard {...props} />
  }
}
