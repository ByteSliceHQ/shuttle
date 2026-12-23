import { Sparkles, TriangleAlert } from 'lucide-react'

import { Link, useConversation, type ConversationRowProps } from '../../public'
import { cn } from '../../ui'

/** A line about the session itself, across the conversation. */
export function Notice({ item, className }: ConversationRowProps<'notice'>) {
  const { identity, withNames } = useConversation()
  const agent = item.threadId === undefined ? undefined : identity(item.threadId)

  return (
    <div className={cn('flex items-center gap-3 py-1 text-[11px]', className)}>
      <span className="bg-border h-px flex-1" />
      <span
        className={cn(
          'inline-flex max-w-[80%] items-center gap-1.5 text-center',
          item.tone === 'error' ? 'text-status-failed' : 'text-muted-foreground',
        )}
      >
        {item.runId !== undefined ? (
          <Sparkles className="text-route-constraint size-3 shrink-0" />
        ) : null}
        {item.tone === 'error' ? <TriangleAlert className="size-3 shrink-0" /> : null}
        <span className="truncate">
          {agent ? `${agent.label}: ` : ''}
          {withNames(item.text)}
        </span>
        {item.runId !== undefined ? (
          <Link
            to={{ page: 'playbook' }}
            className="text-foreground shrink-0 font-medium hover:underline"
          >
            Open playbook
          </Link>
        ) : null}
      </span>
      <span className="bg-border h-px flex-1" />
    </div>
  )
}
