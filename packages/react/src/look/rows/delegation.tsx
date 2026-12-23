import { ChevronRight, TriangleAlert } from 'lucide-react'

import {
  AgentAvatar,
  useConversation,
  useThreadActivity,
  type ConversationRowProps,
} from '../../public'
import { cn, firstLine, statusClass, StatusDot, statusLabel } from '../../ui'

/**
 * An agent's delegated work as one row: who did it, what it came to, and whether it is still
 * going. Opening it shows that agent's own timeline.
 */
export function DelegationCard({ item, className }: ConversationRowProps<'delegation'>) {
  const { identity, openThread } = useConversation()
  const agent = identity(item.threadId)
  const tone = useThreadActivity(item.threadId)
  const label = agent?.label ?? 'Agent'

  const facts = [
    item.agents > 1 ? `${item.agents.toLocaleString()} agents` : null,
    item.toolCalls > 0
      ? `${item.toolCalls.toLocaleString()} ${item.toolCalls === 1 ? 'step' : 'steps'}`
      : null,
    item.changedFiles > 0
      ? `${item.changedFiles.toLocaleString()} ${item.changedFiles === 1 ? 'file' : 'files'} changed`
      : null,
  ].filter((fact) => fact !== null)

  return (
    <div className={cn('pl-10', className)}>
      <button
        type="button"
        onClick={() => openThread(item.threadId)}
        aria-label={`Open ${label}'s work`}
        className="group/delegation bg-card/60 hover:bg-accent/50 ease-snappy flex w-full min-w-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-[background-color,transform] duration-150 active:scale-[0.995]"
      >
        <AgentAvatar identity={agent} threadId={item.threadId} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2 text-[12px]">
            <span className="text-foreground/90 shrink-0 font-medium">{label}</span>
            <StatusDot status={tone} />
            {tone === 'idle' || tone === 'completed' ? null : (
              <span className={cn('shrink-0 text-[11px]', statusClass(tone))}>
                {statusLabel(tone)}
              </span>
            )}
            <span className="text-muted-foreground min-w-0 truncate text-[11.5px] tabular-nums">
              {facts.join(' · ')}
            </span>
            {item.failed > 0 ? (
              <span className="text-status-failed inline-flex shrink-0 items-center gap-1 text-[11.5px] tabular-nums">
                <TriangleAlert className="size-3" />
                {item.failed.toLocaleString()} failed
              </span>
            ) : null}
          </span>
          {item.lastText !== undefined && item.lastText !== '' ? (
            <span className="text-muted-foreground truncate text-[12px]" dir="auto">
              {firstLine(item.lastText)}
            </span>
          ) : null}
        </span>
        <ChevronRight className="text-muted-foreground group-hover/delegation:text-foreground size-3.5 shrink-0 transition-colors duration-100" />
      </button>
    </div>
  )
}
