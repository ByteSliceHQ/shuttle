import { ArrowRight, ChevronRight, CornerDownRight } from 'lucide-react'
import { useState } from 'react'

import {
  agentRole,
  useConversation,
  type ConversationItems,
  type ConversationRowProps,
} from '../../public'
import { cn, firstLine, Markdown } from '../../ui'

const REPORT_VERBS = {
  completed: 'reported back',
  failed: 'failed',
  stopped: 'was stopped',
} satisfies Record<ConversationItems['report']['status'], string>

/**
 * What an agent someone recruited ended with, as the agent that asked was told it. It shows as
 * one line, who reported and how it went, until the reader opens it.
 */
export function HelperReport({ item, className }: ConversationRowProps<'report'>) {
  const { identity, team, openThread } = useConversation()
  const helper = identity(item.helperThreadId)
  const label = helper?.label ?? agentRole(item.agent, team).label
  const [open, setOpen] = useState(false)
  const preview = firstLine(item.text)

  return (
    <div className={cn('pl-10', className)}>
      <div className="bg-card/60 rounded-lg border text-xs">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(
            'hover:bg-accent/40 flex h-8 w-full min-w-0 items-center gap-2 px-2.5 text-left transition-colors duration-100',
            open ? 'rounded-t-lg' : 'rounded-lg',
          )}
        >
          <ChevronRight
            className={cn(
              'text-muted-foreground ease-snappy size-3 shrink-0 transition-transform duration-150',
              open && 'rotate-90',
            )}
          />
          <CornerDownRight className="text-muted-foreground size-3 shrink-0" />
          <span className={cn('shrink-0 font-medium whitespace-nowrap', helper?.role.tone)}>
            {label}
          </span>
          <span
            className={cn(
              'shrink-0 whitespace-nowrap',
              item.status === 'failed' ? 'text-status-failed' : 'text-muted-foreground',
            )}
          >
            {REPORT_VERBS[item.status]}
          </span>
          {!open && preview !== '' ? (
            <span className="text-muted-foreground/60 min-w-0 truncate" dir="auto">
              {preview}
            </span>
          ) : null}
        </button>
        {open ? (
          <div className="space-y-2 border-t px-3 py-2">
            {item.task !== undefined ? (
              <p className="text-muted-foreground text-[11.5px]" dir="auto">
                Asked to: {item.task}
              </p>
            ) : null}
            {item.text !== '' ? (
              <Markdown text={item.text} className="text-[12.5px] leading-relaxed" />
            ) : null}
            <button
              type="button"
              onClick={() => openThread(item.helperThreadId)}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[11.5px] transition-colors duration-100"
            >
              Open {label}&rsquo;s work
              <ArrowRight className="size-3" />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
